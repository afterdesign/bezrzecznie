"""Umowne ogrodzenia panelowe wokół działek z domami.

Przebieg wynika z granic działek w ewidencji, a nie z pomiaru płotów. Zostaje przerwa na bramę od ulicy,
a tam, gdzie OpenStreetMap ma prawdziwe ogrodzenie, rysujemy tylko tamto.
"""
import json

import numpy as np
import shapely
from PIL import Image
from shapely import LineString, Point, STRtree, unary_union
from shapely.ops import substring

from common import CE, CN, OUT, osm
from egib import read
from land import C, PX, ROADS, raster

DOMY = {"residential", "house", "detached", "semidetached_house", "terrace"}
MIN_M2, MAX_M2 = 120, 3500  # działka
BRAMA = 2.3  # połowa szerokości przerwy


def lawns(yards):
    """Trawnik dokładnie po ogrodzenie: teren zabudowy w OSM jest rysowany grubo i mija się z działkami."""
    f = OUT / "cover.png"
    im = np.asarray(Image.open(f)).copy()
    soft = np.isin(im[..., 0], [C[k] for k in ("meadow", "field", "crop", "soil", "scrub", "forest", "grass")])
    hit = soft & (raster(yards, PX) > 0)
    im[hit, 0] = C["residential"]
    Image.fromarray(im).save(f, optimize=True)
    print("trawniki: zmienione m2", round(hit.sum() * PX * PX))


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
    lawns([parcels[i] for i in yards])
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
        c = list(ring.coords)
        front, near = [], min(road.distance(Point(p)) for p in c)
        for a, b in zip(c, c[1:]):  # boki równoległe do ulicy, po jej stronie
            e = LineString([a, b])
            if e.length < 2.5:
                continue
            q = road.project(e.centroid)
            (x0, y0), (x1, y1) = road.interpolate(max(q - 1, 0)).coords[0], road.interpolate(min(q + 1, road.length)).coords[0]
            along = abs((b[0] - a[0]) * (x1 - x0) + (b[1] - a[1]) * (y1 - y0)) / e.length / max(((x1 - x0) ** 2 + (y1 - y0) ** 2) ** .5, 1e-6)
            if along > .7 and road.distance(e.centroid) < near + 6:
                front.append(e)
        if not front:
            front = [min((LineString(q) for q in zip(c, c[1:])), key=lambda e: road.distance(e.centroid))]
        for h in houses:
            e = min(front, key=h.distance)
            narrow = e.length < 9  # szeregowiec: cały front otwarty
            half = e.length / 2 if narrow else BRAMA
            keep = half if narrow else half + 1.5  # brama nie wchodzi w narożnik ani w płot sąsiada
            at = min(max(e.project(h), keep), e.length - keep)
            cuts.append(substring(e, at - half, at + half).buffer(.1, cap_style="flat"))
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
