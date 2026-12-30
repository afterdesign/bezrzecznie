"""Sklepy, usługi i budynki charakterystyczne: co, gdzie i w jakich kolorach."""
import numpy as np
import shapely
from scipy import ndimage

from common import E0, N1, boundary, osm, sample

SERVICE = {"pharmacy", "restaurant", "fast_food", "cafe", "community_centre", "dentist", "doctors", "veterinary",
           "post_office"}
AWNING = {"pastry", "bakery", "restaurant", "fast_food", "cafe", "florist", "butcher", "beauty", "hairdresser"}
# lokale z towarem na półkach; pozostałe mają poczekalnię lub salę
GOODS = {"supermarket", "convenience", "pharmacy", "pastry", "computer", "butcher", "pet", "retail", "garden_centre", "alcohol"}
# brak nazwy w OSM: na szyldzie sam rodzaj sklepu
GENERIC = {"hairdresser": "Fryzjer", "beauty": "Kosmetyka", "pet": "Zoologiczny", "butcher": "Sklep mięsny",
           "tyres": "Opony", "massage": "Masaż", "garden_centre": "Ogrodniczy", "dentist": "Dentysta",
           "doctors": "Lekarz"}
# kolory szyldów (tło, litery); same nazwy, bez znaków firmowych
BRAND = {"Żabka": ("#0a7d3c", "#ffffff"), "Biedronka": ("#ffd400", "#d8232a"), "Netto": ("#ffd400", "#1c1c1c"),
         "Lotto": ("#ffd21f", "#d8232a"), "Stokrotka": ("#1f9a4c", "#ffffff"), "Gminne Centrum Kultury": ("#6a3fc0", "#ffffff")}
KIND = {"pharmacy": ("#1d9c6b", "#ffffff"), "post_office": ("#d8232a", "#ffffff"), "dentist": ("#3aa6d8", "#ffffff"),
        "doctors": ("#3a7ad8", "#ffffff"), "veterinary": ("#4b9f55", "#ffffff"), "beauty": ("#d86a9c", "#ffffff"),
        "hairdresser": ("#8a4fb0", "#ffffff"), "pastry": ("#e08a4a", "#ffffff"), "restaurant": ("#8e2f2f", "#fff0d0"),
        "fast_food": ("#e0701c", "#ffffff"), "computer": ("#2f5fb0", "#ffffff"), "copyshop": ("#2f8f9f", "#ffffff")}


def rgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def shops(jobs):
    """Numer budynku -> lista lokali; lokal należy do najbliższego budynku (do 8 m)."""
    b = boundary()
    tree = shapely.STRtree([j[1] for j in jobs])
    out = {}
    for t, g, _ in osm():
        kind = t.get("shop") or (t.get("amenity") if t.get("amenity") in SERVICE else None)
        p = g.centroid
        if not kind or kind in ("vacant", "mall") or not b.contains(p):
            continue
        name = t.get("name") or GENERIC.get(kind)
        k = int(tree.nearest(p))
        if jobs[k][1].distance(p) > 8 or not name:
            continue
        bg, fg = BRAND.get(name) or KIND.get(kind, ("#3f6fb5", "#ffffff"))
        out.setdefault(k, []).append({"name": name, "kind": kind, "bg": bg, "fg": fg,
                                      "at": (p.x, p.y), "area": "Polygon" in g.geom_type})
    from poprawki import LOKALE
    for k, (_, g, oid) in enumerate(jobs):
        if oid in LOKALE and k in out:  # ta sama ściana co znany lokal, podzielona po równo
            at, n = out[k][0]["at"], len(LOKALE[oid])
            out[k] = []
            for q, (name, kind) in enumerate(LOKALE[oid]):
                bg, fg = BRAND.get(name) or KIND.get(kind, ("#8a5a3c", "#ffffff"))
                out[k].append({"name": name, "kind": kind, "bg": bg, "fg": fg, "at": at, "area": False, "slot": (q, n)})
    # lokal handlowy z ewidencji bez opisu w OSM dostaje witrynę bez szyldu
    for k, (t, g, _) in enumerate(jobs):
        if t["building"] in ("retail", "supermarket") and k not in out and "Górna 7A" != " ".join((t.get("addr:street", ""), t.get("addr:housenumber", ""))):
            out[k] = [{"name": "", "kind": "retail", "bg": "#4a78b8", "fg": "#ffffff", "at": (g.centroid.x, g.centroid.y), "area": True}]
    return out


def height(g_, poly, step=.5):
    x0, y0, x1, y1 = poly.bounds
    e, n = np.meshgrid(np.arange(x0 - 2, x1 + 2, step), np.arange(y0 - 2, y1 + 2, step))
    h = g_["nmpt"][((N1 - n) * 2).astype(int), ((e - E0) * 2).astype(int)] - sample(g_["nmt"], e.ravel(), n.ravel(), 1.0).reshape(e.shape)
    return e, n, np.where(shapely.contains_xy(poly, e, n), h, 0)


def modern_church(g_, poly):
    """Dzieli nowy kościół na nawę, skrzydło, wieżyczkę i część niską według pomiaru wysokości."""
    e, n, h = height(g_, poly)
    lab, k = ndimage.label(ndimage.binary_opening(h > 10.4, iterations=1))
    comp = []
    for i in range(1, k + 1):
        m = lab == i
        if m.sum() > 12:
            comp.append((m.sum(), shapely.MultiPoint(np.c_[e[m], n[m]]).minimum_rotated_rectangle.buffer(.25, join_style="mitre")))
    comp.sort(key=lambda c: -c[0])
    nave = comp[0][1]
    tower = min((c[1] for c in comp[1:]), key=lambda q: q.centroid.y)  # iglica stoi od południa
    x0, y0, x1, y1 = poly.bounds
    turret = shapely.Point(x0 + 4.8, y1 - 3.1).buffer(3)
    wing = shapely.box(tower.centroid.x - 5, y0, tower.centroid.x + 4.5, nave.centroid.y - 9).intersection(poly)
    parts, used = [], shapely.Polygon()
    for flag, q in (("nave", nave), ("spire", tower), ("turret", turret), ("wing", wing), ("low", poly)):
        q = (q if flag in ("nave", "spire", "turret") else q.intersection(poly)).difference(used.buffer(.01)).buffer(-.05).buffer(.05, join_style="mitre")
        q = max(getattr(q, "geoms", [q]), key=lambda s: s.area)
        parts.append((flag, shapely.Polygon(q.exterior)))
        used = used.union(q)
    return parts
