"""Terminy wywozu z odpady-kalendarz, miejsca pojemników przed domami i trasa śmieciarki (symulacja)."""
import heapq
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import shapely
from shapely.geometry import LineString, Point

from common import CE, CN, OUT, osm
from land import ROADS

URL = "https://malinowski.dev/odpady-kalendarz/"
# te budynki nie dostają pojemnika (ta sama lista co NOBIN w web/app.js)
BEZ = {"garage", "garages", "shed", "roof", "outbuilding", "service", "church", "school", "education", "supermarket",
       "retail", "commercial", "office", "warehouse", "industrial", "swimming_pool", "construction"}


def curl(path):
    p = subprocess.run(["curl", "-sS", "-f", "-L", "--max-time", "30", "--retry", "3", "-A", "mapa-3d/1.0", URL + path],
                       capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError(f"{path}: {p.stderr.strip()}")
    return p.stdout


def terminy():
    """Grupy ulic o tych samych terminach: [ulice, {data: [rodzaje]}]."""
    idx = [s for s in json.loads(curl("index.json")) if s["town"] == "Bezrzecze"]
    with ThreadPoolExecutor(6) as ex:
        ics = list(ex.map(lambda s: curl(s["files"][0]["path"]) if len(s["files"]) == 1 else "", idx))
    groups = {}
    for s, text in zip(idx, ics):
        days = {}
        for ev in re.sub(r"\r?\n ", "", text).split("BEGIN:VEVENT")[1:]:
            d, n = re.search(r"DTSTART;VALUE=DATE:(\d{4})(\d\d)(\d\d)", ev), re.search(r"SUMMARY:(.*)", ev)
            days.setdefault("-".join(d.groups()), set()).add(n[1].strip())
        if days:
            groups.setdefault(json.dumps({d: sorted(v) for d, v in sorted(days.items())}, ensure_ascii=False), []).append(s["street"])
        else:
            print("UWAGA odpady: brak terminów dla ulicy", s["street"])
    return [[v, json.loads(k)] for k, v in groups.items()]


def pojemniki(groups, edges):
    """Miejsce przy ulicy przed każdym domem: [x, z, kierunek ulicy, grupa, blok, krawędź, odległość]."""
    group = {s: k for k, (v, _) in enumerate(groups) for s in v}
    roads = [(t.get("name"), ROADS[t["highway"]] / 2, g) for t, g, _ in osm()
             if t.get("highway") in ("tertiary", "residential", "living_street", "service", "unclassified") and g.geom_type == "LineString"]
    rtree = shapely.STRtree([g for _, _, g in roads])
    from egib import read
    houses = [g for _, g in read("budynki")]
    btree = shapely.STRtree(houses)
    etree = shapely.STRtree(edges)
    out, used, no = [], [], 0
    for b in json.loads((OUT / "buildings.json").read_text())["items"]:
        street = b.get("adr", " ").rsplit(" ", 1)[0]
        if b["t"] in BEZ or street not in group:
            continue
        p = Point(CE + b["c"][0], CN - b["c"][1])
        own = [r for r in roads if r[0] == street and r[2].distance(p) < 90]
        name, half, g = min(own, key=lambda r: r[2].distance(p)) if own else roads[int(rtree.nearest(p))]
        s0, best = g.project(p), None
        for ds in sorted(np.arange(-16, 16.1, 1.0), key=abs):
            s = s0 + ds
            if not 0 <= s <= g.length:
                continue
            a, c = g.interpolate(max(s - .6, 0)), g.interpolate(min(s + .6, g.length))
            d = np.array([c.x - a.x, c.y - a.y])
            d /= max(np.hypot(*d), 1e-6)
            nv = np.array([-d[1], d[0]])
            m = g.interpolate(s)
            nv = nv if np.dot(nv, (p.x - m.x, p.y - m.y)) > 0 else -nv
            q = Point(m.x + nv[0] * (half + .95), m.y + nv[1] * (half + .95))
            if any(houses[j].distance(q) < .7 for j in btree.query(q.buffer(1))):
                continue
            if any(roads[j][2].distance(q) < roads[j][1] + .5 for j in rtree.query(q.buffer(5))):
                continue
            if any(abs(q.x - x) < 2 and abs(q.y - y) < 2 for x, y in used):
                continue
            best = (q, np.arctan2(-d[1], d[0]), m)
            break
        if best is None:
            no += 1
            continue
        q, a, m = best
        used.append((q.x, q.y))
        k = int(etree.nearest(m))
        out.append([round(q.x - CE, 1), round(CN - q.y, 1), round(float(a), 2), group[street],
                    int(b.get("lv", 1) >= 3 or b["area"] > 500), k, round(edges[k].project(m), 1)])
    print("pojemniki przed domami:", len(out), "bez miejsca:", no)
    return out


def trasa(net, need):
    """Kolejność odcinków: zawsze najbliższy jeszcze nieobsłużony; wraca do punktu startu."""
    E, n = net["edges"], len(net["nodes"])
    L = [LineString(np.reshape(e[4], (-1, 2))).length for e in E]
    adj = [[] for _ in range(n)]
    for i, e in enumerate(E):
        adj[e[0]].append((e[1], i, 1))
        if not e[3]:
            adj[e[1]].append((e[0], i, -1))

    def paths(src):
        dist, prev, q = {src: 0.0}, {}, [(0.0, src)]
        while q:
            d, u = heapq.heappop(q)
            if d > dist[u]:
                continue
            for v, i, s in adj[u]:
                if d + L[i] < dist.get(v, 1e18):
                    dist[v], prev[v] = d + L[i], (u, i, s)
                    heapq.heappush(q, (dist[v], v))
        return dist, prev

    def walk(prev, src, v):
        r = []
        while v != src:
            u, i, s = prev[v]
            r.append((i, s))
            v = u
        return r[::-1]

    # start: wjazd na mapę najbliżej wsi
    used = [v for i in need for v in E[i][:2]]
    mid = np.mean([net["nodes"][v][:2] for v in used], 0)
    cur = start = min((k for k, q in enumerate(net["nodes"]) if q[2] and adj[k]), key=lambda k: np.hypot(*(np.array(net["nodes"][k][:2]) - mid)))
    left, route = set(need), []
    while left:
        dist, prev = paths(cur)
        opts = [(dist[E[i][0]], i, 1, E[i][0], E[i][1]) for i in left if E[i][0] in dist]
        opts += [(dist[E[i][1]], i, -1, E[i][1], E[i][0]) for i in left if not E[i][3] and E[i][1] in dist]
        if not opts:
            print("odcinki bez dojazdu:", len(left))
            break
        # przy remisie ślepy zaułek najpierw, żeby po niego nie wracać
        _, i, s, a, b = min(opts, key=lambda o: (round(o[0], 1), len(adj[o[4]]), L[o[1]]))
        for k in walk(prev, cur, a) + [(i, s)]:
            route.append(k)
            left.discard(k[0])
        cur = b
    dist, prev = paths(cur)
    if start in dist:
        route += walk(prev, cur, start)
    print("trasa: odcinki", len(route), "obsługiwane", len(need), "km", round(sum(L[i] for i, _ in route) / 1000, 1))
    return [[i, s] for i, s in route]


def main():
    net = json.loads((OUT / "network.json").read_text())["roads"]
    groups = terminy()
    lines = [LineString([(CE + x, CN - z) for x, z in np.reshape(e[4], (-1, 2))]) for e in net["edges"]]
    bins = pojemniki(groups, lines)
    route = trasa(net, sorted({b[5] for b in bins}))
    json.dump({"grupy": groups, "pojemniki": bins, "trasa": route}, open(OUT / "odpady.json", "w"), ensure_ascii=False, separators=(",", ":"))
    print("ulice", sum(len(v) for v, _ in groups), "grupy", len(groups), "dni", [len(d) for _, d in groups])


if __name__ == "__main__":
    main()
