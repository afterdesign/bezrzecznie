"""Teren, mapa pokrycia (klasy pikseli), drzewa i opisy."""
import json
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import shapely
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter, maximum_filter, zoom
from shapely.geometry import box
from shapely.ops import unary_union

from common import CACHE, CE, CN, E0, E1, H, N0, N1, OUT, W, boundary, gz, osm, sample

PX = 0.8  # metrów na piksel mapy pokrycia
GRID = 5  # metrów na oczko terenu

# numer klasy -> nazwa; kolory dla pór roku są w web/app.js
CLASSES = ["grass", "meadow", "field", "forest", "scrub", "water", "residential", "asphalt",
           "paving", "dirt", "path", "sand", "pitch", "cemetery", "parking", "marking", "crop", "soil"]
C = {n: i for i, n in enumerate(CLASSES)}

AREAS = [  # (klucz, wartości, klasa); późniejsze przykrywają wcześniejsze
    ("landuse", {"residential", "retail", "commercial", "industrial", "military", "education"}, "residential"),
    ("landuse", {"farmland"}, "field"),
    ("landuse", {"meadow", "allotments", "recreation_ground"}, "meadow"),
    ("natural", {"grassland", "heath"}, "meadow"),
    ("landuse", {"grass", "village_green"}, "grass"),
    ("leisure", {"park", "garden", "common", "dog_park"}, "grass"),
    ("landuse", {"construction", "brownfield"}, "dirt"),
    ("landuse", {"cemetery"}, "cemetery"),
    ("natural", {"scrub", "wetland"}, "scrub"),
    ("landuse", {"forest"}, "forest"),
    ("natural", {"wood"}, "forest"),
    ("leisure", {"pitch"}, "pitch"),
    ("leisure", {"playground"}, "sand"),
    ("natural", {"sand", "beach"}, "sand"),
]
ROADS = {"primary": 9, "secondary": 8, "tertiary": 7, "unclassified": 5.5, "residential": 5.5,
         "living_street": 5, "service": 3.6, "pedestrian": 4, "track": 2.8, "cycleway": 2.2,
         "footway": 1.6, "path": 1.4, "steps": 1.6}
UNPAVED = {"unpaved", "ground", "dirt", "gravel", "sand", "compacted", "grass", "fine_gravel", "earth"}
SLABS = {"paving_stones", "sett", "concrete:plates", "concrete:lanes", "concrete", "grass_paver", "cobblestone"}


def road_class(t):
    h, s = t["highway"], t.get("surface", "")
    if h == "track" or (s in UNPAVED and h not in ("path", "footway")):
        return "dirt"
    if h in ("path", "footway", "cycleway", "steps", "pedestrian"):
        return "path"
    return "paving" if s in SLABS else "asphalt"


def raster(geoms, px, vals=None):
    """Maluje poligony na siatce o oczku px; wartość 1 albo podana."""
    im = Image.new("L", (round(W / px), round(H / px)), 0)
    d = ImageDraw.Draw(im)
    for k, g in enumerate(geoms):
        for q in getattr(g, "geoms", [g]):
            if q.geom_type != "Polygon":
                continue
            d.polygon([((x - E0) / px, (N1 - y) / px) for x, y in q.exterior.coords], fill=1 if vals is None else vals[k])
            for i in q.interiors:
                d.polygon([((x - E0) / px, (N1 - y) / px) for x, y in i.coords], fill=0)
    return np.asarray(im)


def sdf(geom):
    """Odległość do krawędzi ze znakiem: gładki brzeg przy każdym powiększeniu. 128 = krawędź, 16 = 1 m."""
    m = raster([geom], PX / 2) > 0
    d = (distance_transform_edt(m) - distance_transform_edt(~m)) * PX / 2
    d = d.reshape(d.shape[0] // 2, 2, d.shape[1] // 2, 2).mean((1, 3))
    return np.clip(np.round(128 + d * 16), 0, 255).astype(np.uint8)


def cover(feats):
    base = np.full((round(H / PX), round(W / PX)), C["meadow"], np.uint8)
    for key, vals, cls in AREAS:
        sel = [(g, i) for t, g, i in feats if t.get(key) in vals and "Polygon" in g.geom_type and "building" not in t]
        if not sel:
            continue
        if cls == "field":  # różne uprawy na różnych polach
            v = [[C["field"], C["crop"], C["soil"]][int(i[1:]) % 3] + 1 for _, i in sel]
        else:
            v = [C[cls] + 1] * len(sel)
        m = raster([g for g, _ in sel], PX, v)
        base[m > 0] = m[m > 0] - 1
    water = [g for t, g, _ in feats if (t.get("natural") == "water" or t.get("landuse") in ("basin", "reservoir")) and "Polygon" in g.geom_type]
    water += [g.buffer({"stream": 1.2, "river": 3}.get(t["waterway"], .7)) for t, g, _ in feats
              if t.get("waterway") in ("stream", "ditch", "drain", "river") and g.geom_type == "LineString"
              and t.get("tunnel") not in ("yes", "culvert")]
    roads = [(ROADS[t["highway"]], road_class(t), g) for t, g, _ in feats
             if t.get("highway") in ROADS and g.geom_type == "LineString"
             and t.get("tunnel") != "yes" and t.get("area") != "yes"]
    pick = lambda *k: unary_union([g.buffer(w / 2, quad_segs=6) for w, c, g in roads if c in k])
    lots = [g for t, g, _ in feats if t.get("amenity") == "parking" and "Polygon" in g.geom_type]
    hard = unary_union([pick("asphalt", "paving"), *lots])
    soft = pick("dirt", "path")
    with ThreadPoolExecutor(3) as ex:
        a, b, c = ex.map(sdf, [hard, soft, unary_union(water)])
    Image.fromarray(np.dstack([a, b, c])).save(OUT / "sdf.png", optimize=True)
    # rodzaj nawierzchni zapisany z zapasem, żeby krawędź nie łapała sąsiedniej wartości
    kind = np.maximum(raster([g.buffer(w / 2 + 2.5) for w, k, g in roads if k == "paving"], PX) * 1,
                      raster([g.buffer(w / 2 + .5) for w, k, g in roads if k == "asphalt"], PX) * 2)
    path = raster([g.buffer(w / 2 + 1.5) for w, k, g in roads if k == "path"], PX)
    Image.fromarray(np.dstack([base, np.where(kind == 1, 255, 0).astype(np.uint8), path * 255])).save(OUT / "cover.png", optimize=True)
    old = base.copy()
    old[a > 128] = C["asphalt"]
    old[c > 128] = C["water"]
    return old


def terrain():
    t = np.load(CACHE / "nmt.npy")
    t = gaussian_filter(t, 1.2)
    e = np.linspace(E0, E1, W // GRID + 1)
    n = np.linspace(N1, N0, H // GRID + 1)
    ee, nn = np.meshgrid(e, n)
    g = sample(t, ee, nn, 1.0)
    lo = float(np.floor(g.min()))
    with gz("terrain.bin.gz") as f:
        f.write(np.round((g - lo) * 100).astype(np.uint16).tobytes())
    return {"cols": len(e), "rows": len(n), "step": GRID, "base": lo,
            "max": float(g.max())}


def trees(feats, cov, b):
    nmt = np.load(CACHE / "nmt.npy")
    nmpt = np.load(CACHE / "nmpt.npy")
    chm = nmpt - zoom(nmt, 2, order=1)[:nmpt.shape[0], :nmpt.shape[1]]
    # maska budynków, dróg i linii energetycznych
    m = Image.new("1", (chm.shape[1], chm.shape[0]), 0)
    d = ImageDraw.Draw(m)
    from egib import read
    for t, g, _ in [*feats, *(({"building": "yes"}, g, 0) for _, g in read("budynki"))]:
        q = None
        if "building" in t and "Polygon" in g.geom_type:
            q = g.buffer(1.5)
        elif t.get("power") in ("line", "minor_line") and g.geom_type == "LineString":
            q = g.buffer(9 if t["power"] == "line" else 1.5)
        elif t.get("power") in ("tower", "pole"):
            q = g.buffer(5 if t["power"] == "tower" else 1.5)
        if q is not None:
            for r in getattr(q, "geoms", [q]):
                d.polygon([((x - E0) * 2, (N1 - y) * 2) for x, y in r.exterior.coords], fill=1)
    mask = np.asarray(m)
    chm = np.where(mask, 0, chm).clip(0, 38)
    # zieleń z ortofotomapy odsiewa dźwigi, wiaty i nowe domy spoza OSM
    o = np.load(CACHE / "orto.npy", mmap_mode="r")[1::2, 1::2].astype(np.float32)
    green = gaussian_filter(2 * o[..., 1] - o[..., 0] - o[..., 2], 2)
    sm = gaussian_filter(chm, 1.1)
    peak = np.zeros(sm.shape, bool)
    for lo, hi, size in ((2.5, 6, 7), (6, 12, 11), (12, 40, 15)):
        peak |= (sm == maximum_filter(sm, size)) & (sm >= lo) & (sm < hi)
    peak &= green > 2
    r, c = np.nonzero(peak)
    e, n = E0 + (c + .5) / 2, N1 - (r + .5) / 2
    h = np.maximum(chm[r, c], sm[r, c])
    rc = np.minimum(((N1 - n) / PX).astype(int), cov.shape[0] - 1), \
        np.minimum(((e - E0) / PX).astype(int), cov.shape[1] - 1)
    cls = cov[rc]
    keep = ~np.isin(cls, [C["asphalt"], C["field"], C["crop"], C["soil"], C["water"]])
    inside = shapely.contains_xy(b.buffer(30), e, n)
    rng = np.random.default_rng(7)
    keep &= inside | (rng.random(len(e)) < .6)
    e, n, h, r, c, inside = (a[keep] for a in (e, n, h, r, c, inside))
    # smukła korona = iglaste: jak szybko spada wysokość 1,5 m od wierzchołka
    ring = np.mean([sm[np.clip(r + a, 0, sm.shape[0] - 1), np.clip(c + k, 0, sm.shape[1] - 1)]
                    for a, k in ((3, 0), (-3, 0), (0, 3), (0, -3))], 0)
    slope = (sm[r, c] - ring) / np.maximum(h, 1)
    conifer = (slope > .2) & (h > 5)
    from poprawki import BEZ_DRZEW, WYCIETE
    cut = [g.buffer(BEZ_DRZEW[k]) for at, g in read("budynki") if (k := at["ID_BUDYNKU"].split(".")[-1].replace("_BUD", "")) in BEZ_DRZEW]
    cut += [shapely.Point(CE + x, CN - z).buffer(1.5) for x, z in WYCIETE]
    ok = ~shapely.contains_xy(unary_union(cut), e, n)
    print("wycięte przy budynkach", int((~ok).sum()))
    e, n, h, r, c, inside, conifer = (q[ok] for q in (e, n, h, r, c, inside, conifer))
    z = sample(nmt, e, n, 1.0)
    out = np.c_[np.round((e - CE) * 10), np.round((CN - n) * 10), np.round(z * 10),
                np.round(h * 10) * np.where(conifer, -1, 1)].astype(np.int16)
    with gz("trees.bin.gz") as f:
        f.write(out.tobytes())
    print("drzewa", len(out), "iglaste", int(conifer.sum()), "w obrębie", int(inside.sum()))
    return len(out)


def main():
    feats = osm()
    b = boundary()
    cov = cover(feats)
    meta = {"extent": [W, H], "terrain": terrain(), "classes": CLASSES}
    # liniowe przybliżenie szer./dł. geogr. -> metry sceny, dla pozycji GPS autobusów
    from pyproj import Transformer
    tr = Transformer.from_crs(4326, 2180, always_xy=True)
    la, lo = np.meshgrid(np.linspace(53.443, 53.474, 8), np.linspace(14.427, 14.476, 8))
    e, n = tr.transform(lo.ravel(), la.ravel())
    A = np.c_[np.ones(e.size), la.ravel() - 53.458, lo.ravel() - 14.455]
    gx, gz = (np.linalg.lstsq(A, v, rcond=None)[0] for v in (e - CE, CN - n))
    print("błąd przybliżenia GPS [m]", round(float(max(np.abs(A @ gx - e + CE).max(), np.abs(A @ gz - CN + n).max())), 2))
    meta["geo"] = [round(float(v), 3) for v in (*gx, *gz)]
    meta["trees"] = trees(feats, cov, b)
    ring = max(getattr(b, "geoms", [b]), key=lambda g: g.area).simplify(1).exterior.coords
    meta["boundary"] = [[round(x - CE, 1), round(CN - y, 1)] for x, y in ring]
    near = b.buffer(5)
    pois = []
    for t, g, _ in feats:
        kind = t.get("amenity") or t.get("shop") or ("bus_stop" if t.get("highway") == "bus_stop" else None)
        if kind and t.get("name") and kind != "vacant":
            c = g.centroid
            if b.contains(c):
                pois.append([t["name"], kind, round(c.x - CE, 1), round(CN - c.y, 1)])
    meta["pois"] = pois
    poles = []
    for t, g, _ in feats:
        if g.geom_type == "Point" and (t.get("highway") == "street_lamp" or t.get("power") in ("tower", "pole")):
            k = "lamp" if t.get("highway") else t["power"]
            poles.append([k, round(g.x - CE, 1), round(CN - g.y, 1)])
    meta["poles"] = poles
    lines = []
    for t, g, _ in feats:
        if t.get("power") in ("line", "minor_line") and g.geom_type == "LineString":
            q = g.intersection(box(E0, N0, E1, N1))
            for s in getattr(q, "geoms", [q]):
                if s.geom_type == "LineString":
                    lines.append([t["power"], [[round(x - CE, 1), round(CN - y, 1)] for x, y in s.coords]])
    meta["lines"] = lines
    fences = []
    for t, g, _ in feats:
        if t.get("barrier") in ("fence", "wall", "hedge", "retaining_wall") and g.geom_type == "LineString" \
                and near.intersects(g):
            fences.append([t["barrier"], [[round(x - CE, 1), round(CN - y, 1)] for x, y in g.simplify(.3).coords]])
    meta["fences"] = fences
    json.dump(meta, open(OUT / "meta.json", "w"), ensure_ascii=False, separators=(",", ":"))
    print("miejsca", len(pois), "słupy", len(poles), "ogrodzenia", len(fences), meta["terrain"])


if __name__ == "__main__":
    main()
