"""Sieć dróg dla ruchu, przebieg ulic do podpisów i autobusy z rozkładu GTFS."""
import collections
import csv
import io
import json
import zipfile

import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString, Point, box
from shapely.ops import linemerge, unary_union
from shapely.strtree import STRtree

from common import CE, CN, E0, E1, N0, N1, OUT, RAW, boundary, osm

SPEED = {"secondary": 50, "tertiary": 46, "unclassified": 42, "residential": 30, "living_street": 18, "service": 14}
to2180 = Transformer.from_crs(4326, 2180, always_xy=True)
XZ = lambda x, y: [round(x - CE, 1), round(CN - y, 1)]
AREA = box(E0, N0, E1, N1)


def roads():
    ways = []
    for el in json.loads((RAW / "osm/osm.json").read_text())["elements"]:
        t = el.get("tags", {})
        if el["type"] == "way" and t.get("highway") in SPEED and t.get("area") != "yes" \
                and t.get("access") not in ("no",) and t.get("service") not in ("driveway", "parking_aisle"):
            ways.append((t, [(p["lon"], p["lat"]) for p in el["geometry"]]))
    use = collections.Counter(p for _, c in ways for p in c)
    ends = {p for _, c in ways for p in (c[0], c[-1])}
    nodes, edges = {}, []

    def node(p, out):
        return nodes.setdefault(p, [len(nodes), *XZ(*to2180.transform(*p)), out])[0]

    for t, c in ways:
        run = []
        def flush(run, cut):
            if len(run) < 2:
                return
            xy = [XZ(*to2180.transform(*p)) for p in run]
            L = sum(np.hypot(a[0] - b[0], a[1] - b[1]) for a, b in zip(xy, xy[1:]))
            if L < 1:
                return
            one = 1 if t.get("oneway") == "yes" or t.get("junction") == "roundabout" else 0
            edges.append([node(run[0], 0), node(run[-1], 0), SPEED[t["highway"]], one, [v for p in xy for v in p]])
        for p in c:
            x, y = to2180.transform(*p)
            if not (E0 + 3 < x < E1 - 3 and N0 + 3 < y < N1 - 3):
                flush(run, True)
                run = []
                continue
            run.append(p)
            if len(run) > 1 and (use[p] > 1 or p in ends):
                flush(run, False)
                run = [p]
        flush(run, True)
    deg = collections.Counter(n for e in edges for n in e[:2])
    ns = sorted(nodes.values())
    m = 25  # węzeł przy krawędzi mapy to wyjazd
    lim = ((E1 - E0) / 2 - m, (N1 - N0) / 2 - m)
    out = [[x, z, 1 if deg[i] == 1 and (abs(x) > lim[0] - 40 or abs(z) > lim[1] - 40) else 0] for i, x, z, _ in ns]
    print("sieć: węzły", len(out), "odcinki", len(edges), "wyjazdy", sum(o[2] for o in out))
    return {"nodes": out, "edges": edges}


def streets():
    b = boundary().buffer(8)
    by = collections.defaultdict(list)
    for t, g, _ in osm():
        if t.get("highway") and t.get("name") and g.geom_type == "LineString" and b.intersects(g):
            by[t["name"]].append((t["highway"], g))
    out = []
    for name, gs in by.items():
        u = unary_union([g for _, g in gs]).intersection(AREA)
        m = linemerge(u) if u.geom_type != "LineString" else u
        parts = [p.simplify(.6) for p in getattr(m, "geoms", [m]) if p.length > 12]
        if parts:
            main = any(h in ("tertiary", "secondary") for h, _ in gs)
            out.append([name, 1 if main else 0, [[v for c in p.coords for v in XZ(*c)] for p in sorted(parts, key=lambda p: -p.length)]])
    print("ulice", len(out))
    return sorted(out, key=lambda s: -s[1])


def sec(t):
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def centred(ln, best, tree, segs, slow):
    """Trasa GTFS biegnie prawym pasem albo obok jezdni; przesuwa ją na oś ulicy z OSM. Zwraca punkty i położenia przystanków."""
    end = max(best[-1], best[0] + 1)
    ds = np.unique(np.concatenate([np.arange(best[0], end, 4), np.clip(best, None, end), [end]]))
    P = np.array([ln.interpolate(d).coords[0] for d in ds])
    A = np.array([ln.interpolate(max(d - 3, 0)).coords[0] for d in ds])
    B = np.array([ln.interpolate(min(d + 3, ln.length)).coords[0] for d in ds])
    move = np.full((len(ds), 2), np.nan)
    for i, (p, a, b) in enumerate(zip(P, A, B)):
        v = (b - a) / max(np.hypot(*(b - a)), 1e-6)
        pt, top = Point(p), 12
        for j in tree.query(pt.buffer(12)):
            (x0, y0), (x1, y1) = segs[j].coords
            w = np.array([x1 - x0, y1 - y0]) / max(segs[j].length, 1e-6)
            c = segs[j].distance(pt) + (4 if slow[j] else 0)
            if abs(v @ w) > .8 and c < top:
                top = c
                move[i] = np.array(segs[j].interpolate(segs[j].project(pt)).coords[0]) - p
    ok = ~np.isnan(move[:, 0])
    if ok.any():  # bez pasującej ulicy (pętla, zakręt) przesunięcie przechodzi płynnie między sąsiadami
        for k in (0, 1):
            m = np.interp(ds, ds[ok], move[ok, k])
            P[:, k] += np.convolve(np.pad(m, 1, mode="edge"), [.25, .5, .25], "valid")
    cut = [int(np.searchsorted(ds, min(b, end) - 1e-6)) for b in best]
    pts, at, run = [tuple(P[0])], [0.0], 0.0
    for a, b in zip(cut, cut[1:]):  # upraszczamy między przystankami, żeby ich położenia się zgadzały
        if b > a:
            g = LineString(P[a:b + 1]).simplify(.25)
            run += g.length
            pts += list(g.coords)[1:]
        at.append(round(run, 1))
    if len(pts) < 2:
        pts.append(tuple(P[-1]))
    return pts, at


def buses():
    segs, slow = [], []
    for t, g, _ in osm():
        if t.get("highway") in {*SPEED, "primary"} and g.geom_type == "LineString":
            c = list(g.coords)
            segs += [LineString(q) for q in zip(c, c[1:])]
            slow += [t["highway"] == "service"] * (len(c) - 1)
    tree = STRtree(segs)
    z = zipfile.ZipFile(RAW / "gtfs/gtfs.zip")
    rd = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig"))
    stops = {}
    for s in rd("stops.txt"):
        x, y = to2180.transform(float(s["stop_lon"]), float(s["stop_lat"]))
        stops[s["stop_id"]] = (s["stop_name"], x, y, s.get("stop_code") or s["stop_id"])
    near = {k for k, s in stops.items() if AREA.contains(Point(s[1], s[2]))}
    trips = {t["trip_id"]: t for t in rd("trips.txt")}
    st = collections.defaultdict(list)
    keep = set()
    for s in rd("stop_times.txt"):
        st[s["trip_id"]].append((int(s["stop_sequence"]), s["stop_id"], sec(s["departure_time"])))
        if s["stop_id"] in near:
            keep.add(s["trip_id"])
    routes = {r["route_id"]: r["route_short_name"] for r in rd("routes.txt")}
    shp = collections.defaultdict(list)
    need = {trips[k]["shape_id"] for k in keep}
    for s in rd("shapes.txt"):
        if s["shape_id"] in need:
            shp[s["shape_id"]].append((int(s["shape_pt_sequence"]), float(s["shape_pt_lon"]), float(s["shape_pt_lat"])))
    lines = {k: LineString(list(zip(*to2180.transform([p[1] for p in sorted(v)], [p[2] for p in sorted(v)])))) for k, v in shp.items()}
    pats, plist, out, svc = {}, [], [], {}
    for k in keep:
        t, seq = trips[k], sorted(st[k])
        inside = [i for i, s in enumerate(seq) if s[1] in near]
        seq = seq[max(inside[0] - 1, 0):inside[-1] + 2]
        key = (t["shape_id"], tuple(s[1] for s in seq))
        if key not in pats:
            ln = lines[t["shape_id"]]
            cum, best = 0.0, []
            for s in seq:  # rzut na trasę zawsze do przodu, bo pętle mijają ten sam punkt dwa razy
                p = Point(stops[s[1]][1:3])
                ds = np.arange(cum, ln.length + 5, 5)
                dd = np.array([ln.interpolate(d).distance(p) for d in ds])
                ok = np.nonzero(dd < dd.min() + 12)[0]
                cum = float(ds[ok[0]])
                j = ok[0]
                while j + 1 < len(dd) and dd[j + 1] < dd[j]:
                    j += 1
                cum = float(ds[j])
                best.append(cum)
            pts, at = centred(ln, best, tree, segs, slow)
            pats[key] = len(plist)
            plist.append({"line": routes[t["route_id"]], "to": t["trip_headsign"],
                          "pts": [v for c in pts for v in XZ(*c)],
                          "d": at, "s": [s[1] for s in seq]})
        svc.setdefault(t["service_id"], len(svc))
        out.append([pats[key], svc[t["service_id"]], [s[2] for s in seq]])
    cal = [None] * len(svc)
    for c in rd("calendar.txt"):
        if c["service_id"] in svc:
            days = [int(c[d]) for d in ("sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday")]
            cal[svc[c["service_id"]]] = [days, int(c["start_date"]), int(c["end_date"]), [], []]
    for i, c in enumerate(cal):
        if c is None:
            cal[i] = [[0] * 7, 0, 0, [], []]
    for c in rd("calendar_dates.txt"):
        if c["service_id"] in svc:
            cal[svc[c["service_id"]]][3 if c["exception_type"] == "1" else 4].append(int(c["date"]))
    used = {s for p in plist for s in p["s"]} & near
    sl = {k: [stops[k][0], *XZ(stops[k][1], stops[k][2]), stops[k][3],
              sorted({p["line"] for p in plist if k in p["s"]})] for k in used}
    print("autobusy: linie", sorted({p["line"] for p in plist}), "warianty", len(plist), "kursy", len(out), "przystanki", len(sl))
    return {"patterns": plist, "trips": sorted(out, key=lambda t: t[2][0]), "services": cal, "stops": sl}


if __name__ == "__main__":
    json.dump({"roads": roads(), "streets": streets(), "bus": buses()}, open(OUT / "network.json", "w"),
              ensure_ascii=False, separators=(",", ":"))
