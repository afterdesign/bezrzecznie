"""Wspólne ustawienia: zakres mapy, układ współrzędnych i wczytywanie OSM."""
import gzip
import json
import pathlib

import numpy as np
import shapely
from pyproj import Transformer
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import polygonize, unary_union

ROOT = pathlib.Path(__file__).resolve().parent.parent
RAW = ROOT / "data/raw"
CACHE = ROOT / "data/cache"
OUT = ROOT / "web/data"
CACHE.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)

# Zakres mapy w EPSG:2180 (metry): E na wschód, N na północ.
E0, E1 = 196550, 199750
N0, N1 = 629500, 632860
W, H = E1 - E0, N1 - N0
CE, CN = (E0 + E1) / 2, (N0 + N1) / 2  # środek sceny; x = E - CE, z = CN - N

_to2180 = Transformer.from_crs(4326, 2180, always_xy=True)


def gz(name):
    """Plik wynikowy spakowany gzipem: GitHub Pages nie kompresuje sam plików .bin."""
    return gzip.GzipFile(OUT / name, "wb", 9, mtime=0)


def boundary():
    return shapely.from_wkt((RAW / "boundary.wkt").read_text().strip()).buffer(0)


def _coords(geom):
    lon = [p["lon"] for p in geom if p]
    lat = [p["lat"] for p in geom if p]
    return list(zip(*_to2180.transform(lon, lat)))


def _polygon(el):
    if el["type"] == "way":
        c = _coords(el["geometry"])
        return Polygon(c).buffer(0) if len(c) >= 4 and c[0] == c[-1] else None
    outer = [LineString(_coords(m["geometry"])) for m in el["members"]
             if m.get("role") != "inner" and len(m.get("geometry", [])) > 1]
    inner = [LineString(_coords(m["geometry"])) for m in el["members"]
             if m.get("role") == "inner" and len(m.get("geometry", [])) > 1]
    g = unary_union(list(polygonize(unary_union(outer)))) if outer else None
    if g is None or g.is_empty:
        return None
    if inner:
        g = g.difference(unary_union(list(polygonize(unary_union(inner)))))
    return g


def osm(surowe=False):
    """Zwraca listę (tags, geom, id): poligony dla obszarów, linie i punkty dla reszty."""
    out = []
    for el in json.loads((RAW / "osm/osm.json").read_text())["elements"]:
        t = el.get("tags", {})
        if el["type"] == "node":
            g = Point(_to2180.transform(el["lon"], el["lat"]))
        else:
            g = None
            closed = el["type"] == "relation" or (
                el["geometry"][0] == el["geometry"][-1])
            linear = ("highway" in t and t.get("area") != "yes") or "barrier" in t
            if closed and not linear:
                g = _polygon(el)
            if g is None and el["type"] == "way" and len(el["geometry"]) > 1:
                g = LineString(_coords(el["geometry"]))
        if g is not None and not g.is_empty:
            out.append((t, g, f"{el['type'][0]}{el['id']}"))
    if surowe:
        return out
    from poprawki import popraw
    return popraw(out)


def sample(grid, e, n, res):
    """Interpolacja dwuliniowa siatki (wiersz 0 = północ) w punktach E, N."""
    from scipy.ndimage import map_coordinates
    r = (N1 - np.asarray(n)) / res - 0.5
    c = (np.asarray(e) - E0) / res - 0.5
    return map_coordinates(grid, [r, c], order=1, mode="nearest")
