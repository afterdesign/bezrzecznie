"""Bryły budynków: obrys z OSM, kształt dachu dopasowany do NMPT, kolor z ortofotomapy.

Dach opisuje jedna z postaci (u wzdłuż kalenicy, v w poprzek, w metrach):
  płaski         z = H
  jednospadowy   z = H + s*v
  dwuspadowy     z = H - s*|v - c|
  czterospadowy  z = H - s*max(|v - c|, |u - m| - r)      (r=0 daje namiotowy)
Każda postać jest odcinkami płaska, więc obrys tniemy wzdłuż załamań i dostajemy
dokładne połacie oraz szczyty bez siatkowania.
"""
import colorsys
import json
import sys
import zlib
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from scipy.optimize import least_squares
from shapely.geometry import LineString, Polygon, box
from shapely.geometry.polygon import orient
from shapely.ops import split

from common import CACHE, CE, CN, E0, N1, OUT, boundary, gz, osm, sample

SMALL = {"garage", "garages", "transportation", "shed", "service", "outbuilding", "roof",
         "carport", "farm_auxiliary", "greenhouse", "hut"}
SKIP = {"swimming_pool", "no", "demolished"}


def frame(poly):
    """Osie najmniejszego prostokąta opisanego; u wzdłuż dłuższego boku."""
    r = poly.minimum_rotated_rectangle
    c = np.array(r.exterior.coords)[:4]
    a, b = c[1] - c[0], c[2] - c[1]
    la, lb = np.hypot(*a), np.hypot(*b)
    if lb > la:
        a, la, lb = b, lb, la
    o = c.mean(0)
    u = a / la
    return o, u, np.array([-u[1], u[0]]), la, lb


def roof_z(kind, p, u, v):
    if kind == "flat":
        return np.full_like(u, p[0])
    if kind == "shed":
        return p[0] + p[1] * v
    if kind == "gable":
        return p[0] - p[1] * np.abs(v - p[2])
    d = np.maximum(np.abs(v - p[2]), np.abs(u - p[3]) - p[4])
    return p[0] - p[1] * np.maximum(d, 0)


def fit(poly, pts, z):
    """Najlepsza postać dachu: (błąd, kind, params, o, u, v)."""
    o, ax, ay, la, lb = frame(poly)
    top = float(np.percentile(z, 92))
    med = float(np.median(z))
    best = (float(np.mean(np.minimum(np.abs(z - med), 1.5))) , "flat", np.array([med]), o, ax, ay)
    flat = best[0]
    if len(z) < 12:
        return best, flat
    q = pts - o
    for axes, L, B in (((ax, ay), la, lb), ((-ay, ax), lb, la)):
        u, v = q @ axes[0], q @ axes[1]
        k = max(1, len(z) // 600)
        us, vs, zs = u[::k], v[::k], z[::k]
        half = B / 2
        trials = [("shed", [med, 0.1], [-np.inf, -1], [np.inf, 1], .03),
                  ("gable", [top, .7, 0], [top - 3, .08, -half * .5], [top + 3, 1.8, half * .5], .05)]
        if L >= B * .98:
            for r in (max(L / 2 - half, .1), .1):
                trials.append(("hip", [top, .6, 0, 0, r],
                               [top - 3, .08, -half * .4, -L * .3, 0],
                               [top + 3, 1.8, half * .4, L * .3, L / 2 + .1], .07))
        for kind, p0, lo, hi, penalty in trials:
            try:
                s = least_squares(lambda p: roof_z(kind, p, us, vs) - zs, p0, bounds=(lo, hi),
                                  loss="soft_l1", f_scale=.3, max_nfev=40)
            except ValueError:
                continue
            err = float(np.mean(np.minimum(np.abs(roof_z(kind, s.x, u, v) - z), 1.5))) + penalty
            if err < best[0]:
                best = (err, kind, s.x, o, axes[0], axes[1])
    return best, flat


def creases(kind, p, o, ax, ay):
    """Linie załamań dachu jako długie odcinki w EPSG:2180."""
    big = 400.0
    w = lambda u, v: o + ax * u + ay * v
    if kind == "gable":
        return [LineString([w(-big, p[2]), w(big, p[2])])]
    if kind == "hip":
        c, m, r = p[2], p[3], p[4]
        out = [LineString([w(m - r, c), w(m + r, c)])] if r > .05 else []
        for s in (-1, 1):
            for t in (-1, 1):
                out.append(LineString([w(m + s * r, c), w(m + s * (r + big), c + t * big)]))
        return out
    return []


def cut(poly, kind, p, o, ax, ay):
    if kind in ("flat", "shed"):
        return [poly]
    if kind == "gable":
        return [g for g in split(poly, creases(kind, p, o, ax, ay)[0]).geoms if g.area > .02]
    c, m, r = p[2], p[3], p[4]
    big = 400.0
    w = lambda u, v: tuple(o + ax * u + ay * v)
    regions = [
        Polygon([w(m - r, c), w(m + r, c), w(m + r + big, c + big), w(m - r - big, c + big)]),
        Polygon([w(m + r, c), w(m - r, c), w(m - r - big, c - big), w(m + r + big, c - big)]),
        Polygon([w(m + r, c), w(m + r + big, c - big), w(m + r + big, c + big)]),
        Polygon([w(m - r, c), w(m - r - big, c + big), w(m - r - big, c - big)])]
    out = []
    for reg in regions:
        g = poly.intersection(reg.buffer(0))
        out += [h for h in getattr(g, "geoms", [g]) if h.geom_type == "Polygon" and h.area > .02]
    return out


PALETTE = [(222, 88, 66), (240, 132, 74), (198, 92, 68), (168, 66, 68), (164, 112, 80), (122, 86, 78),
           (84, 92, 116), (98, 124, 168), (142, 152, 170), (190, 198, 208), (218, 198, 158), (98, 152, 108)]


def roof_color(rgb):
    """Najbliższy kolor z palety gry do koloru dachu na ortofotomapie."""
    # zdjęcie ma niebieskawą mgiełkę, stąd korekta bieli
    m = np.clip(np.median(rgb, 0) * (1.07, 1.0, .88) / 255, 0, 1)
    h, sat, v = colorsys.rgb_to_hsv(*m)
    warm = h < .12 or h > .92
    if warm and sat > .16:
        pick = 1 if v > .72 and h > .03 else 0 if v > .6 else 2 if v > .47 else 3 if h < .025 or h > .92 else 4 if v > .36 else 5
    elif .22 < h < .45 and sat > .16:
        pick = 11
    elif sat > .2 and h < .2:
        pick = 10 if v > .6 else 4
    else:
        pick = 9 if v > .72 else 8 if v > .52 else 7 if .5 < h < .75 and sat > .14 else 6
    return PALETTE[pick]


WALLS = [(253, 246, 226), (255, 251, 240), (251, 234, 200), (247, 224, 190), (242, 243, 240),
         (253, 229, 210), (232, 238, 246), (250, 240, 206)]
TRIM = (255, 255, 250)

_g = {}


def _load():
    _g["nmt"] = np.load(CACHE / "nmt.npy", mmap_mode="r")
    _g["nmpt"] = np.load(CACHE / "nmpt.npy", mmap_mode="r")
    _g["old"] = np.load(CACHE / "nmpt_2022.npy", mmap_mode="r")
    _g["orto"] = np.load(CACHE / "orto.npy", mmap_mode="r")


from poprawki import BASEN, CZESCI  # noqa: E402


def grid_points(poly, step):
    x0, y0, x1, y1 = poly.bounds
    e, n = np.meshgrid(np.arange(np.floor(x0 / step) * step + step / 2, x1, step),
                       np.arange(np.floor(y0 / step) * step + step / 2, y1, step))
    e, n = e.ravel(), n.ravel()
    k = shapely.contains_xy(poly, e, n)
    return e[k], n[k]


def levels_of(t):
    try:
        return float(t.get("building:levels", "0").replace(",", "."))
    except ValueError:
        return 0.0


def one(job):
    t, poly, oid, near, road, shops = job
    if not _g:
        _load()
    poly = poly.simplify(.15)
    if poly.geom_type != "Polygon":
        poly = max(poly.geoms, key=lambda g: g.area)
    ring = np.array(poly.exterior.coords)
    ground = sample(_g["nmt"], ring[:, 0], ring[:, 1], 1.0)
    base = float(np.median(ground))
    inner = poly.buffer(-.6)
    if inner.is_empty or inner.area < 4:
        inner = poly
    e, n = grid_points(inner, .5)
    r, c = ((N1 - n) / .5).astype(int), ((e - E0) / .5).astype(int)
    z = _g["nmpt"][r, c].astype(float) if len(e) else np.array([base])
    year = "2022" if len(e) and _g["old"][r, c].mean() > .5 else "2024"
    lv = levels_of(t)
    small = t["building"] in SMALL or poly.area < 45
    measured = len(z) >= 6 and np.median(z) - base > (1.6 if small else 2.2)
    er, nr = grid_points(poly.buffer(-.4) if poly.area > 20 else poly, .5)
    rgb = _g["orto"][((N1 - nr) * 4).astype(int), ((er - E0) * 4).astype(int)] if len(er) else np.array([[130, 110, 100]])
    # las w miejscu nowego budynku: zieleń na zdjęciu i postrzępiona wysokość to nie dach
    g3 = np.median(rgb.astype(int), 0)
    if measured and poly.area > 60 and 2 * g3[1] - g3[0] - g3[2] > 8 and np.percentile(z, 90) - np.percentile(z, 10) > 5 and np.abs(np.diff(z)).mean() > .5:
        measured = False
        print("  las zamiast dachu:", oid, t.get("name") or t["building"], round(poly.area))
    err = None
    if t.get("_part") == "spire":  # hełm wieży: strome cztery połacie, zmierzone gzyms i szczyt
        o, ax, ay, la, lb = frame(poly)
        eave, top = np.percentile(z, 6), np.percentile(z, 99.5)
        kind, p, err = "hip", np.array([top, (top - eave) / (lb / 2), 0, 0, 0]), 0
    elif measured:
        # drzewa nad dachem i dziury przy krawędziach psują dopasowanie
        med = np.median(z)
        ok = (z > base + 1.5) & (z < med + 7)
        (err, kind, p, o, ax, ay), flat = fit(poly, np.c_[e, n][ok], z[ok])
        if kind != "flat" and flat - err < .06:
            kind, p = "flat", np.array([med])
    else:
        # nie ma go jeszcze na pomiarze z 2024: wysokość z liczby pięter
        o, ax, ay, la, lb = frame(poly)
        h = 2.6 if small else 5.6 if t["building"] == "supermarket" else max(3.2, 3.0 * max(lv, 1) + .3)
        h = t.get("_h", h)
        if small or lv >= 3 or poly.area > 400:
            kind, p = "flat", np.array([base + h])
        else:
            s = .6
            kind, p = "hip", np.array([base + h + s * lb / 2, s, 0, 0, max((la - lb) / 2, 0)])
    zf = lambda e, n: roof_z(kind, p, (np.c_[e, n] - o) @ ax, (np.c_[e, n] - o) @ ay)
    # okap nie niżej niż 1,9 m nad gruntem
    floor = base + 1.9

    if not measured:
        rgb = np.array([[150, 80, 62]] if t["building"] != "supermarket" else [[150, 152, 160]])
    h32 = zlib.crc32(oid.encode())
    rc = roof_color(rgb)
    wc = WALLS[h32 % len(WALLS)]
    church = t["building"] in ("church", "chapel")
    school = t["building"] in ("school", "education") and poly.area > 90
    wallflag = 12 if t.get("_modern") else 10 if church else 11 if school else 1
    if church:
        wc = (246, 240, 226) if not t.get("_modern") else (226, 196, 172)
        rc = rc if not t.get("_part") else (112, 128, 142) if t.get("_modern") else (78, 84, 104)
    if school:
        wc = (250, 247, 238)
    if t["building"] == "supermarket" or any(q["kind"] == "supermarket" for q in shops or []):
        wallflag, wc = 13, (232, 234, 238)  # market: jasna blacha zamiast okien mieszkalnych
    if t["building"] == "swimming_pool":
        wallflag, wc, rc = 15, (246, 249, 252), (196, 206, 216)
    signs = []
    sheet = bool(t.get("_modern")) or t["building"] in ("retail", "supermarket", "warehouse", "industrial") and poly.area > 150
    if sheet and not church:  # hala: blacha w kolorze ze zdjęcia, bez niebieskiej mgiełki
        rc = tuple(int(v) for v in np.clip(np.median(rgb, 0) * (1.2, 1.13, 1.02), 60, 236))

    pos, nor, col, uv = [], [], [], []

    def tri(P, normal, color, kindflag, UV, slope=0.0):
        for q, w in zip(P, UV):
            pos.append((q[0] - CE, q[2], CN - q[1]))
            nor.append((normal[0], normal[2], -normal[1], np.clip(slope / 2, -1, 1)))
            col.append((*color, kindflag))
            uv.append(w)

    lines = creases(kind, p, o, ax, ay)
    pitched = kind != "flat"

    def edges(pg):
        """Krawędzie obrysu pocięte na załamaniach dachu: (a, b, L, [(s0, s1)...], normalna)."""
        for k, ring_ in enumerate([pg.exterior, *pg.interiors]):
            c2 = np.array(orient(Polygon(ring_)).exterior.coords)
            if k:  # dziedziniec: ściany patrzą do środka
                c2 = c2[::-1]
            for a, b in zip(c2[:-1], c2[1:]):
                d = b - a
                L = np.hypot(*d)
                if L < .02:
                    continue
                seg = LineString([a, b])
                ts = {0.0, 1.0}
                for l in lines:
                    x = seg.intersection(l)
                    for g in getattr(x, "geoms", [x]):
                        if g.geom_type == "Point" and not g.is_empty:
                            ts.add(float(np.clip(seg.project(g) / L, 0, 1)))
                ts = sorted(ts)
                yield a, b, d, L, [q for q in zip(ts[:-1], ts[1:]) if q[1] - q[0] > 1e-4], (d[1] / L, -d[0] / L, 0)

    def quad(A, B, a0, b0, a1, b1, nn, color, flag, us=(0, 1), L=1.0, slope=0.0):
        Q = [(*A, a0), (*B, b0), (*B, b1), (*A, a1)]
        U = [us[0], us[1], us[1], us[0]]
        for ix in ((0, 1, 2), (0, 2, 3)):
            tri([Q[i] for i in ix], nn, color, flag,
                [(U[i], Q[i][2] - base, (a1 if i in (0, 3) else b1) - base, L) for i in ix], slope)

    # okap wystaje poza ściany, ale nie wchodzi na sąsiada w szeregu
    over = (.5 if poly.area > 45 else .3) if pitched else .12
    rp = poly.buffer(over, join_style="mitre", mitre_limit=2.5)
    if near is not None:
        rp = rp.difference(near.buffer(.03)).union(poly).buffer(0)
        if rp.geom_type != "Polygon":
            rp = max(rp.geoms, key=lambda g: g.area)
    rp = rp.simplify(.03)
    rfloor = floor - .35
    lift = .12 if pitched else .3
    for piece in cut(rp, kind, p, o, ax, ay):
        for g in shapely.constrained_delaunay_triangles(piece).geoms:
            q = np.array(orient(g).exterior.coords)[:3]
            zz = np.maximum(zf(q[:, 0], q[:, 1]), rfloor) + lift
            P = np.c_[q, zz]
            nn = np.cross(P[1] - P[0], P[2] - P[0])
            ln = np.linalg.norm(nn)
            if ln < 1e-6:
                continue
            q0 = q - o
            slant = max(np.sqrt(max(1 - (nn[2] / ln) ** 2, 0)), .05)  # odległość wzdłuż połaci, żeby rzędy dachówek były równe
            tri(P, nn / ln, rc, (13 if sheet else 0) if pitched else 7, np.c_[q0 @ ax, (zz - base) / slant if pitched else q0 @ ay, zz - base, np.zeros(3)])
    for a, b, d, L, segs, nn in edges(rp):
        for s0, s1 in segs:
            A, B = a + d * s0, a + d * s1
            za, zb = np.maximum(zf([A[0], B[0]], [A[1], B[1]]), rfloor) + lift
            th = .34 if pitched else .5
            quad(A, B, za - th, zb - th, za, zb, nn, TRIM if pitched else tuple(int(c * .82) for c in rc), 4)
    # ściany po obrysie (szczyty wychodzą same); drzwi na ścianie od strony ulicy
    low = float(ground.min()) - .6
    walls = list(edges(poly))
    door = -1
    if road is not None and measured or not small:
        best = 1e9
        for i, (a, b, d, L, segs, nn) in enumerate(walls):
            m = (a + b) / 2
            if L < (2.4 if small else 3.0) or (near is not None and near.distance(shapely.Point(m)) < .4):
                continue
            q = shapely.Point(m + np.array(nn[:2]) * 2)
            dist = road.distance(q) if road is not None else 0
            if dist < best:
                best, door = dist, i
    for i, (a, b, d, L, segs, nn) in enumerate(walls):
        flag = wallflag if wallflag > 1 else (5 if i == door else 2) if small else (3 if i == door else 1)
        for s0, s1 in segs:
            A, B = a + d * s0, a + d * s1
            za, zb = np.maximum(zf([A[0], B[0]], [A[1], B[1]]), floor)
            # u liczone od środka ściany, żeby okna układały się symetrycznie
            quad(A, B, low, low, za, zb, nn, wc, flag, ((s0 - .5) * L, (s1 - .5) * L), L, (zb - za) / ((s1 - s0) * L))
    # komin (umowny) tuż za kalenicą domów mieszkalnych
    if kind in ("gable", "hip") and poly.area > 70 and not small and wallflag == 1 and not sheet:
        side = 1 if h32 & 1 else -1
        c0 = o + ax * ((p[3] if kind == "hip" else 0) + side * (min(p[4], 3) if kind == "hip" else frame(poly)[3] * .22)) + ay * (p[2] + .8)
        if poly.buffer(-1).contains(shapely.Point(c0)):
            top, bot, w = float(p[0]) + .75, float(p[0]) - 2, .42
            cs = [c0 + ax * x * w + ay * y * w for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
            for A, B in zip(cs, cs[1:] + cs[:1]):
                e_ = (B - A) / np.hypot(*(B - A))
                quad(A, B, bot, bot, top, top, (e_[1], -e_[0], 0), (206, 120, 96), 6)
            for ix in ((0, 1, 2), (0, 2, 3)):
                tri([(*cs[i], top) for i in ix], (0, 0, 1), (92, 72, 78), 6, [(0, 0, 0, 0)] * 3)
    def block(c, d, half, z0, z1, color, flag=4):
        """Prostopadłościan: środek c, kierunek d, połowy boków (wzdłuż, w poprzek)."""
        d = np.array(d[:2], float)
        f = np.array([-d[1], d[0]])
        cs = [np.array(c) + d * x * half[0] + f * y * half[1] for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        for A, B in zip(cs, cs[1:] + cs[:1]):
            e_ = (B - A) / max(np.hypot(*(B - A)), 1e-6)
            quad(A, B, z0, z0, z1, z1, (e_[1], -e_[0], 0), color, flag)
        for zt, nz in ((z1, 1), (z0, -1)):
            for ix in ((0, 1, 2), (0, 2, 3)) if nz > 0 else ((0, 2, 1), (0, 3, 2)):
                tri([(*cs[i], zt) for i in ix], (0, 0, nz), color, flag, [(0, 0, 0, 0)] * 3)

    # krzyż na szczycie wieży albo nad fasadą starego kościoła
    if t.get("_part") == "spire":
        top = float(p[0])
        for half, z0, z1 in (((.12, .12), top - .3, top + 2.3), ((.65, .12), top + 1.3, top + 1.55)):
            block(o, ax, half, z0, z1, (242, 200, 92))

    def front(s, taken):
        """Witryna lokalu na ścianie najbliższej punktu z OSM, a dla dużych sklepów od strony parkingu."""
        big = s["kind"] == "supermarket" or s["area"] or poly.area > 800 and s["kind"] != "pharmacy"
        want = min(20, 14 + poly.area / 300) if s["kind"] == "supermarket" else 8 if s["kind"] in ("community_centre", "swimming_pool") else 7 if s["area"] else 4.8
        best = None
        for i, (a, b, d, L, segs, nn) in enumerate(walls):
            if L < 3.2:
                continue
            m, nv = (a + b) / 2, np.array(nn[:2])
            if near is not None and near.distance(shapely.Point(m + nv * .5)) < .4:
                continue
            q = shapely.Point(s["at"])
            sd = LineString([a, b]).distance(q)
            if s["area"] or s["kind"] == "supermarket":
                sd = sd * .15 + road.distance(shapely.Point(m + nv * 9)) - min(L, 30) * .5
            if best is None or sd < best[0]:
                best = (sd, i)
        if best is None:
            return
        i = best[1]
        a, b, d, L, segs, nn = walls[i]
        nv, dv = np.array(nn[:2]), d / L
        w = min(want, L - .5)
        # miejsce wolne na ścianie najbliżej lokalu
        c0 = float(np.dot(np.array(s["at"]) - a, dv)) if not s["area"] else L / 2
        spots = [x for x in np.arange(w / 2 + .2, L - w / 2 - .19, .25) if all(abs(x - y) >= (w + v) / 2 + .15 for j, y, v in taken if j == i)]
        if "slot" in s:  # od lewej, patrząc z ulicy
            q, m_ = s["slot"]
            w, spots, c0 = min(5.4, L / m_ - .4), [L * (q + .5) / m_], 0
        if not spots:
            return
        u = min(spots, key=lambda x: abs(x - c0))
        taken.append((i, u, w))
        c = a + dv * u
        gz = float(sample(_g["nmt"], np.array([c[0] + nv[0]]), np.array([c[1] + nv[1]]), 1.0)[0])
        from places import AWNING, GOODS, rgb as hexc
        bg = hexc(s["bg"])
        roofz = float(np.maximum(zf([c[0]], [c[1]]), floor)[0]) - gz
        vh = 3.4 if s["kind"] == "supermarket" else 3.0 if roofz > 4.2 else max(2.4, roofz - .95)
        A, B = c - dv * w / 2 + nv * .16, c + dv * w / 2 + nv * .16
        Q = [(*A, gz - .3), (*B, gz - .3), (*B, gz + vh), (*A, gz + vh)]
        U = [(-w / 2, -.3, vh, w), (w / 2, -.3, vh, w), (w / 2, vh, vh, w), (-w / 2, vh, vh, w)]
        for ix in ((0, 1, 2), (0, 2, 3)):
            tri([Q[k] for k in ix], nn, bg, 8 if s["kind"] in GOODS else 14, [U[k] for k in ix])
        z0, sh, out = gz + vh, .75, .32
        if s["kind"] == "supermarket":  # zadaszenie wejścia, nad nim duży szyld
            block(c + nv * .6, dv, (w / 2 + .3, .6), z0, z0 + .25, (244, 246, 250))
            for sx in (-1, 1):
                block(c + dv * sx * (w / 2 - .1) + nv * 1.05, dv, (.1, .1), gz - .3, z0, (206, 212, 222))
            z0, sh, out = z0 + .25, 1.5, 1.2
        elif s["kind"] == "swimming_pool":  # daszek nad wejściem, obok biała tablica z logo
            block(c + nv * 1.1, dv, (w / 2 + .5, 1.1), z0, z0 + .3, bg)
            q = c + dv * (w / 2 + 4) + nv * .14
            block(q, dv, (2.6, .14), gz + .75, gz + 4.75, (255, 255, 255))
            q = q + nv * .17
            signs.append(["Dobra Fala", "#ffffff", s["bg"], round(q[0] - CE, 2), round(gz + .8, 2), round(CN - q[1], 2),
                          round(nn[0], 3), round(-nn[1], 3), 5.0, 3.9, "dobra-fala", s["kind"]])
        elif s["kind"] in AWNING:
            P = [c - dv * w / 2 + nv * .16, c + dv * w / 2 + nv * .16, c + dv * w / 2 + nv * 1.35, c - dv * w / 2 + nv * 1.35]
            Z = [z0, z0, z0 - .5, z0 - .5]
            for ix in ((0, 2, 1), (0, 3, 2)):
                tri([(*P[k], Z[k]) for k in ix], (*(nv * .4), .92), bg, 9, [((-w / 2, w / 2, w / 2, -w / 2)[k], (0, 0, 1.2, 1.2)[k], 0, w) for k in ix])
            quad(P[3], P[2], Z[3] - .25, Z[2] - .25, Z[3], Z[2], nn, bg, 9, (-w / 2, w / 2), w)
        if s["kind"] == "community_centre":  # kolorowe chorągwie po bokach wejścia
            for sx, col_ in ((-1, (240, 96, 84)), (1, (250, 184, 60))):
                q = c + dv * sx * (w / 2 + .7) + nv * .75
                block(q, dv, (.05, .05), gz - .3, gz + 5, (220, 224, 232))
                block(q + dv * sx * .4, dv, (.36, .03), gz + 2, gz + 4.8, col_)
        if s["name"] and s["kind"] != "swimming_pool":
            sw = min(w, max(2.6, len(s["name"]) * sh * .52 + .6))
            block(c + nv * (out - .16), dv, (sw / 2, .2), z0, z0 + sh, bg)
            q = c + nv * (out + .16)
            signs.append([s["name"], s["bg"], s["fg"], round(q[0] - CE, 2), round(z0 + .04, 2), round(CN - q[1], 2),
                          round(nn[0], 3), round(-nn[1], 3), round(sw - .1, 2), round(sh - .08, 2), "", s["kind"]])

    taken = []
    for s in sorted(shops or [], key=lambda s: s["kind"] != "supermarket"):
        front(s, taken)
    if t.get("name", "").startswith("Szkoła") or t.get("_school"):
        i = max(range(len(walls)), key=lambda i: walls[i][3] - road.distance(shapely.Point((walls[i][0] + walls[i][1]) / 2 + np.array(walls[i][5][:2]) * 5)))
        a, b, d, L, segs, nn = walls[i]
        c, nv = (a + b) / 2, np.array(nn[:2])
        zt = float(np.maximum(zf([c[0]], [c[1]]), floor)[0]) + .35
        block(c + nv * .1, d / L, (4.6, .12), zt, zt + 1.15, (47, 111, 214))
        q = c + nv * .36
        signs.append(["Szkoła Podstawowa", "#2f6fd6", "#ffffff", round(q[0] - CE, 2), round(zt + .04, 2), round(CN - q[1], 2),
                      round(nn[0], 3), round(-nn[1], 3), 9.1, 1.07])
        for k_, col_ in ((0, (255, 255, 255)), (1, (220, 40, 60))):  # maszt z flagą
            f = c + nv * 5 + d / L * 3
            gz = float(sample(_g["nmt"], np.array([f[0]]), np.array([f[1]]), 1.0)[0])
            block(f, d / L, (.06, .06), gz, gz + 8, (225, 228, 236))
            block(f + d / L * .95, d / L, (.9, .03), gz + 7.4 - .55 * k_, gz + 7.95 - .55 * k_, col_)
    height = float(np.percentile(np.maximum(zf(ring[:, 0], ring[:, 1]), floor), 50)) - base
    if kind in ("gable", "hip"):
        ridge = float(p[0]) - base
    else:
        ridge = height
    info = {"id": oid, "t": t["building"], "h": round(max(ridge, height), 1), "roof": kind,
            "src": "brak" if not measured else year, "area": round(poly.area),
            "c": [round(poly.centroid.x - CE, 1), round(CN - poly.centroid.y, 1)],
            "err": None if err is None else round(err, 2)}
    adr = " ".join(x for x in (t.get("addr:street") or t.get("addr:place"), t.get("addr:housenumber")) if x)
    if adr:
        info["adr"] = adr
    if lv:
        info["lv"] = lv
    if t.get("name"):
        info["name"] = t["name"]
    if signs:
        info["signs"] = signs
    if shops:
        info["shops"] = sorted({s["name"] for s in shops if s["name"]})
    return info, pos, nor, col, uv


def build(job):
    """Budynek złożony z kilku części daje jeden wpis na liście."""
    t, poly, oid, near, road, shops = job
    if not _g:
        _load()
    if t["building"] == "church" and "Josemarii" in t.get("name", ""):
        import places
        res = [one((dict(t, _part=f, _modern=1), q, oid + f, None, road, None)) for f, q in places.modern_church(_g, poly)]
        info = dict(res[0][0], id=oid, area=round(poly.area), h=max(r[0]["h"] for r in res),
                    c=[round(poly.centroid.x - CE, 1), round(CN - poly.centroid.y, 1)])
        return (info, *(sum((r[k] for r in res), []) for k in range(1, 5)))
    if oid == BASEN:  # dwie hale; wejście i logo na niższej, od ulicy Górnej
        parts = sorted(((CZESCI[i], g) for _, g, i in osm() if i in CZESCI), key=lambda q: q[0])
        res = [one((dict(t, _h=h), g, oid, parts[1 - k][1], road, shops if k == 0 else None)) for k, (h, g) in enumerate(parts)]
        info = dict(res[0][0], area=round(poly.area), h=max(h for h, _ in parts), src="osm",
                    c=[round(poly.centroid.x - CE, 1), round(CN - poly.centroid.y, 1)])
        return (info, *(sum((r[k] for r in res), []) for k in range(1, 5)))
    return one(job)


def drop_underground(jobs):
    """Garaże pod osiedlami mają w OSM obrys budynku, a na nich stoją bloki.

    Jeśli duży obrys zawiera inne budynki, a poza nimi teren nie wystaje ponad grunt,
    to obiekt jest pod ziemią.
    """
    _g or _load()
    tree = shapely.STRtree([g for _, g, _ in jobs])
    keep = []
    for k, (t, g, i) in enumerate(jobs):
        if t.get("location") == "underground" or t.get("layer", "0").startswith("-"):
            print("  pod ziemią (tag):", i, t["building"], round(g.area))
            continue
        others = [jobs[j][1] for j in tree.query(g) if j != k and jobs[j][1].area < g.area]
        rest = g.difference(shapely.union_all(others).buffer(1.5)) if others else g
        garage = t["building"] in SMALL or g.area > 400
        if garage and others and rest.area < .85 * g.area and rest.area > 20:
            e, n = grid_points(rest.buffer(-1), 1.0)
            if len(e) > 10:
                h = _g["nmpt"][((N1 - n) * 2).astype(int), ((e - E0) * 2).astype(int)] - sample(_g["nmt"], e, n, 1.0)
                if np.median(h) < 1.8:
                    print("  pod ziemią (pomiar):", i, t["building"], round(g.area), round(float(np.median(h)), 1), "m")
                    continue
        keep.append((t, g, i))
    return keep


KIND = {"m": "residential", "t": "garage", "i": "outbuilding", "g": "manufacture", "h": "retail", "b": "office",
        "k": "school", "s": "warehouse", "p": "industrial"}
PLAIN = {"yes", "residential", "service", "manufacture", "outbuilding", "transportation", "garage"}


def gather(b):
    """Obrysy z ewidencji (EGiB); OSM daje nazwy, adresy i to, czego ewidencja nie prowadzi (np. wiaty)."""
    import addresses
    from egib import read
    feats = osm()
    o = [(t, g, i) for t, g, i in feats if t.get("building") and t["building"] not in SKIP
         and "Polygon" in g.geom_type and g.area > 6 and b.contains(g.representative_point())]
    tree = shapely.STRtree([g for _, g, _ in o])
    jobs, matched = [], set()
    for at, g in read("budynki"):
        if not b.contains(g.representative_point()):
            continue
        t = {"building": KIND.get(at.get("RODZAJ"), "yes"), "building:levels": at.get("KONDYGNACJE_NADZIEMNE", "0")}
        best, ba = None, .3
        for j in tree.query(g):
            a = o[j][1].intersection(g).area
            if a > .3 * o[j][1].area:
                matched.add(j)
            if a / g.area > ba:
                best, ba = j, a / g.area
        if best is not None:
            ot = o[best][0]
            t.update({k: v for k, v in ot.items() if k.startswith("addr:") or k in ("name", "location", "layer")})
            if ot["building"] in ("church", "chapel", "school", "education") or (
                    ot["building"] not in PLAIN and t["building"] not in ("garage", "outbuilding")):
                t["building"] = ot["building"]
        jobs.append((t, g, at["ID_BUDYNKU"].split(".")[-1].replace("_BUD", "")))
    extra = [(dict(o[j][0], _osm="1"), o[j][1], o[j][2]) for j in range(len(o)) if j not in matched]
    # adresy z punktów OSM w obrysie, a resztę domów z usługi adresowej GUGiK
    pts = [(t, g) for t, g, _ in feats if g.geom_type == "Point" and t.get("addr:housenumber")]
    pt = shapely.STRtree([g for _, g in pts])
    todo = []
    for t, g, i in jobs:
        if t.get("addr:housenumber"):
            continue
        hit = [pts[j][0] for j in pt.query(g) if g.contains(pts[j][1])]
        if hit:
            t.update({k: v for k, v in hit[0].items() if k.startswith("addr:")})
        elif t["building"] not in ("garage", "outbuilding"):
            todo.append((i, g.centroid.x, g.centroid.y))
    known = addresses.fill(todo)
    geo = {i: g for _, g, i in jobs}
    n = 0
    for t, g, i in jobs:
        a = known.get(i)
        if a and not t.get("addr:housenumber") and geo[i].distance(shapely.Point(a[2], a[3])) < 6:
            t["addr:street"], t["addr:housenumber"] = a[0], a[1]
            n += 1
    print("EGiB", len(jobs), "tylko OSM", len(extra), "adresy z GUGiK", n, "z", len(todo))
    return jobs + extra


def main():
    b = boundary()
    jobs = gather(b)
    jobs = drop_underground(jobs)
    # budynek tylko z OSM zostaje, jeśli widać go w pomiarze (reszta to zwykle rozbiórki)
    seen = []
    for t, g, i in jobs:
        if "_osm" in t:
            e, n = grid_points(g.buffer(-.5) if g.area > 20 else g, .5)
            if not len(e) or np.median(_g["nmpt"][((N1 - n) * 2).astype(int), ((e - E0) * 2).astype(int)] - sample(_g["nmt"], e, n, 1.0)) < 1.8:
                continue
        seen.append((t, g, i))
    print("z OSM zostało", sum("_osm" in t for t, _, _ in seen))
    tree = shapely.STRtree([g for _, g, _ in seen])
    rd = [g for t, g, _ in osm() if t.get("highway") in ("tertiary", "residential", "living_street", "service", "unclassified")
          and g.geom_type == "LineString"]
    rt = shapely.STRtree(rd)
    import places
    shops = places.shops(seen)
    old = next(g for t, g, _ in seen if "Różańcowej" in t.get("name", ""))
    for t, g, _ in seen:
        if t["building"] == "education" and g.area < 45 and g.distance(old) < 1:  # wieża zapisana osobno jako oświata
            t.update(building="church", name="Wieża kościoła pw. Matki Boskiej Różańcowej", _part="spire")
        if t["building"] == "school" and t.get("addr:street") == "Górna":
            t["_school"] = 1
    pool = next(k for k, (_, _, i) in enumerate(seen) if i == BASEN)
    seen[pool][0].update(building="swimming_pool", name="Basen Dobra Fala")
    at = seen[pool][1].centroid
    shops[pool] = [{"name": "Dobra Fala", "kind": "swimming_pool", "bg": "#1b3e6c", "fg": "#ffffff", "at": (at.x, at.y), "area": True}]
    main_rd = shapely.union_all([g for t, g, _ in osm() if t.get("highway") == "tertiary" and g.geom_type == "LineString"])
    lots = [g for t, g, _ in osm() if t.get("amenity") == "parking" and "Polygon" in g.geom_type]
    jobs = []
    for k, (t, g, i) in enumerate(seen):
        nb = [seen[j][1] for j in tree.query(g.buffer(1.2)) if j != k and seen[j][1].distance(g) < 1.1]
        if "_school" in t or k == pool:  # szyld od ulicy, nie od podwórza
            jobs.append((t, g, i, shapely.union_all(nb) if nb else None, main_rd, shops.get(k)))
            continue
        jobs.append((t, g, i, shapely.union_all(nb) if nb else None,
                     shapely.union_all([q for q in lots if q.distance(g) < 40]) if k in shops and any(q.distance(g) < 40 for q in lots) else rd[rt.nearest(g)], shops.get(k)))
    with ProcessPoolExecutor(6) as ex:
        res = list(ex.map(build, jobs, chunksize=20))
    infos = [r[0] for r in res]
    pos = np.array([p for r in res for p in r[1]], np.float32)
    nor = np.array([p for r in res for p in r[2]], np.float32)
    col = np.array([p for r in res for p in r[3]], np.uint8)
    uv = np.array([p for r in res for p in r[4]], np.float32)
    ids = np.concatenate([np.full(len(r[1]), i, np.uint16) for i, r in enumerate(res)])
    n = len(pos)
    with gz("buildings.bin.gz") as f:
        # kolejność trzyma wyrównanie: float32, potem int16, potem bajty
        f.write(np.round(pos * 16).astype(np.int16).tobytes())
        f.write(np.round(uv * 32).clip(-32767, 32767).astype(np.int16).tobytes())
        f.write(ids.tobytes())
        f.write(np.round(nor * 127).astype(np.int8).tobytes())
        f.write(col.tobytes())
    json.dump({"n": n, "items": infos}, open(OUT / "buildings.json", "w"), ensure_ascii=False,
              separators=(",", ":"))
    from collections import Counter
    print("budynki", len(infos), "wierzchołki", n)
    print("lokale", sum(len(v) for v in shops.values()), "szyldy", [s[0] for i in infos for s in i.get("signs", [])])
    print("dachy", Counter(i["roof"] for i in infos), "źródło", Counter(i["src"] for i in infos))
    e = np.array([i["err"] for i in infos if i["err"] is not None])
    print("błąd dopasowania [m] p50/p80/p95:", np.percentile(e, [50, 80, 95]).round(2))
    big = sorted((i for i in infos if i["err"] and i["area"] > 80), key=lambda i: -i["err"])[:12]
    for i in big:
        print("  ", i["err"], i["roof"], i["t"], i["area"], i.get("adr"), i.get("name"), i["c"])


if __name__ == "__main__":
    main()
