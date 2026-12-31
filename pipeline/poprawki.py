"""Ręczne poprawki do danych: rzeczy nowsze niż OpenStreetMap i pomiary GUGiK."""

# nazwa w OSM -> nazwa aktualna
NAZWY = {"Na zieloym wzgórzu": "Na zielonym wzgórzu",  # literówka
         "Pani Biedronka": "Fit Cake"}

# budowy, które już się skończyły: teren budowy w OSM -> co tam teraz jest
UKONCZONE = {"w1315312273": "grass"}

# pływalnia Dobra Fala, działka 66/144: numer w ewidencji i części z OSM z wysokością
BASEN = "2051"
CZESCI = {"w1315312271": 5.29, "w1315312272": 7.7}


# lokale w kolejności od lewej, patrząc z ulicy: numer budynku w ewidencji -> (nazwa, rodzaj)
LOKALE = {"1819": [("Żabka", "convenience"), ("Lotto", "lottery"), ("Cinnamon Garden", "cafe"), ("Berlin Döner Kebab", "fast_food")]}
# budynki, wokół których wycięto drzewa: numer -> promień w metrach
BEZ_DRZEW = {"1819": 12}
# pojedyncze drzewa do usunięcia: x, z na mapie (te same co w adresie strony)
WYCIETE = [(176.8, -64.8)]  # zasłaniało Fit Cake
# lokale stojące w innym miejscu niż w OSM: id punktu -> x, z na mapie; witryna trafia na najbliższą ścianę
MIEJSCA = {"n12346831794": (176.2, -77.3),  # Fit Cake: środek ściany od ulicy Górnej
           "n2912426485": (748.2, -272.9)}  # Żabka, Bukszpanowa 38: ściana od podjazdu
# lokale, które zmieniły najemcę: id punktu w OSM -> co tam teraz jest
ZMIENIONE = {"n2912426485": {"name": "Żabka", "shop": "convenience"}}  # w OSM pusty lokal po Carrefourze
# lokale, których w OSM nie ma: nazwa, rodzaj, x, z na mapie; położenie z listy sklepów na zabka.pl
NOWE = [("Żabka", "convenience", 42.9, -396.3)]  # Górna 18B


def popraw(feats):
    """Zamienia nazwy i traktuje chodniki oraz dojazdy na ukończonej budowie jak gotowe."""
    from shapely.geometry import Point

    from common import CE, CN
    done = [g.buffer(1) for _, g, i in feats if i in UKONCZONE]
    out = []
    for t, g, i in feats:
        if t.get("name") in NAZWY:
            t = dict(t, name=NAZWY[t["name"]])
        t = ZMIENIONE.get(i, t)
        if i in MIEJSCA:
            g = Point(CE + MIEJSCA[i][0], CN - MIEJSCA[i][1])
        if i in UKONCZONE:
            t = {"landuse": UKONCZONE[i]}
        elif t.get("highway") == "construction" and any(d.intersects(g) for d in done):
            t = dict(t, highway=t.get("construction", "service"))
        out.append((t, g, i))
    out += [({"name": n, "shop": k}, Point(CE + x, CN - z), f"nowy{q}") for q, (n, k, x, z) in enumerate(NOWE)]
    return out


def wyrownaj():
    """Zasypuje w pomiarze wykop ukończonej budowy: teren przechodzi gładko między brzegami."""
    import numpy as np
    import shapely
    from scipy.interpolate import griddata
    from scipy.ndimage import median_filter

    from common import CACHE, E0, N1, osm
    nmt, nmpt = np.load(CACHE / "nmt.npy"), np.load(CACHE / "nmpt.npy")
    for _, g, i in osm(surowe=True):
        if i not in UKONCZONE:
            continue
        x0, y0, x1, y1 = g.buffer(9).bounds
        r0, r1, c0, c1 = int(N1 - y1), int(N1 - y0), int(x0 - E0), int(x1 - E0)
        n, e = np.meshgrid(N1 - np.arange(r0, r1) - .5, E0 + np.arange(c0, c1) + .5, indexing="ij")
        hole = shapely.contains_xy(g.buffer(3), e, n)
        rim = shapely.contains_xy(g.buffer(8), e, n) & ~hole
        win = median_filter(nmt[r0:r1, c0:c1], 5)
        print("wykop", i, "przed", nmt[r0:r1, c0:c1][hole].min(), "brzeg", win[rim].min(), win[rim].max())
        win = nmt[r0:r1, c0:c1]
        win[hole] = griddata(np.c_[e[rim], n[rim]], median_filter(win, 5)[rim], np.c_[e[hole], n[hole]], "linear")
        big = np.kron(win, np.ones((2, 2), np.float32))
        h2 = np.kron(hole, np.ones((2, 2), bool))
        nmpt[2 * r0:2 * r1, 2 * c0:2 * c1][h2] = big[h2]
        assert not np.isnan(win).any()
    np.save(CACHE / "nmt.npy", nmt)
    np.save(CACHE / "nmpt.npy", nmpt)


if __name__ == "__main__":
    wyrownaj()
