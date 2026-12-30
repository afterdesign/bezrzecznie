"""Budynki i działki z ewidencji powiatu polickiego (WFS wgkik.policki.pl)."""
import re

import numpy as np
from shapely.geometry import Polygon

from common import RAW


def read(kind):
    """Zwraca listę (atrybuty, poligon) w układzie E, N."""
    txt = (RAW / f"egib/{kind}.gml").read_text()
    out = []
    for m in re.findall(rf"<ms:{kind}>(.*?)</ms:{kind}>", txt, re.S):
        rings = []
        for tag in ("exterior", "interior"):
            for r in re.findall(rf"<gml:{tag}>.*?<gml:posList[^>]*>([^<]*)<", m, re.S):
                a = np.array(r.split(), float).reshape(-1, 2)[:, ::-1]  # plik ma N, E
                rings.append((tag, a))
        polys = [Polygon(a) for t, a in rings if t == "exterior" and len(a) >= 4]
        if not polys:
            continue
        g = max(polys, key=lambda p: p.area).buffer(0)
        for t, a in rings:
            if t == "interior" and len(a) >= 4:
                g = g.difference(Polygon(a).buffer(0))
        at = dict(re.findall(r"<ms:([A-Z_]+)>([^<]*)</ms:\1>", m))
        if g.area > 1:
            out.append((at, g))
    return out
