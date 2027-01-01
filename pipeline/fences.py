"""Umowne ogrodzenia panelowe wokół działek z domami.

Przebieg wynika z granic działek w ewidencji, a nie z pomiaru płotów. Zostaje przerwa na bramę od ulicy,
a tam, gdzie OpenStreetMap ma prawdziwe ogrodzenie, rysujemy tylko tamto.
"""
import json

import shapely
from shapely import Point, STRtree, unary_union

from common import CE, CN, OUT, osm
from egib import read
from land import ROADS

DOMY = {"residential", "house", "detached", "semidetached_house", "terrace"}
MIN_M2, MAX_M2 = 120, 3500  # działka
BRAMA = 2.3  # połowa szerokości przerwy


def main():
    parcels = [g for a, g in read("dzialki") if a["NUMER_OBREBU"] == "0001" and a["NUMER_JEDNOSTKI"] == "321101_2"]
    tree = STRtree(parcels)
    yards = {}
    for b in json.loads((OUT / "buildings.json").read_text())["items"]:
        if b["t"] in DOMY and b["area"] < 400 and (b.get("lv") or 2) <= 3:
            p = Point(CE + b["c"][0], CN - b["c"][1])
            for i in tree.query(p, predicate="within"):
                if MIN_M2 < parcels[i].area < MAX_M2:
                    yards.setdefault(int(i), []).append(p)
    feats = osm()
    ways = [(t["highway"], g) for t, g, _ in feats if t.get("highway") in ROADS and g.geom_type == "LineString" and t.get("tunnel") != "yes"]
    drive = [g for k, g in ways if k not in ("footway", "path", "steps", "cycleway", "pedestrian")]
    dtree = STRtree(drive)
    cuts = [g.buffer(ROADS[k] / 2 + .3) for k, g in ways]
    cuts += [g.buffer(2) for t, g, _ in feats if t.get("barrier") in ("fence", "wall", "hedge", "retaining_wall")]
    cuts += [g.buffer(.6) for _, g in read("budynki")]
    gates = 0
    for i, houses in yards.items():
        ring = parcels[i].exterior
        road = drive[dtree.nearest(parcels[i])]
        if road.distance(parcels[i]) > 25:
            continue
        pts = [ring.interpolate(d) for d in range(0, int(ring.length))]
        near = min(road.distance(p) for p in pts)
        front = [p for p in pts if road.distance(p) < near + 2.5]  # brama na wprost domu, nie w narożniku
        for h in houses:
            g = min(front, key=h.distance)
            narrow = parcels[i].minimum_rotated_rectangle.exterior.coords
            side = min(Point(narrow[0]).distance(Point(narrow[1])), Point(narrow[1]).distance(Point(narrow[2])))
            cuts.append(g.buffer(4 if side < 9 else BRAMA))  # szeregowiec: cały front otwarty
            gates += 1
    lines = shapely.line_merge(unary_union([parcels[i].exterior for i in yards]).difference(unary_union(cuts)))
    out, total = [], 0
    for g in getattr(lines, "geoms", [lines]):
        g = g.simplify(.15)
        if g.length < 1.5:
            continue
        total += g.length
        c = [(round((x - CE) * 10), round((CN - y) * 10)) for x, y in g.coords]
        out.append([v for k, (x, z) in enumerate(c) for v in ((x, z) if not k else (x - c[k - 1][0], z - c[k - 1][1]))])
    (OUT / "fences.json").write_text(json.dumps(out, separators=(",", ":")))
    print("działki z domami", len(yards), "bramy", gates, "odcinki", len(out), "km", round(total / 1000, 1))


if __name__ == "__main__":
    main()
