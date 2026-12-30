"""Arkusze NMT/NMPT (.asc) i kafle ortofotomapy -> jedna siatka na zakres mapy."""
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, zoom

from common import CACHE, E0, E1, H, N0, N1, RAW, W


def read_asc(path):
    head = {}
    with open(path) as f:
        while True:
            pos = f.tell()
            parts = f.readline().split()
            if not parts or not parts[0][0].isalpha():
                f.seek(pos)
                break
            head[parts[0].lower()] = float(parts[1])
        data = np.fromstring(f.read(), sep=" ", dtype=np.float32)
    nc, nr = int(head["ncols"]), int(head["nrows"])
    assert data.size == nc * nr, f"{path}: niepełny plik ({data.size} z {nc * nr})"
    data = data.reshape(nr, nc)
    data[data == head.get("nodata_value", -9999)] = np.nan
    cs = head["cellsize"]
    x = head.get("xllcorner", head.get("xllcenter", 0) - cs / 2)
    y = head.get("yllcorner", head.get("yllcenter", 0) - cs / 2)
    return data, x, y, cs


def mosaic(kind, res):
    grid = np.full((int(H / res), int(W / res)), np.nan, np.float32)
    old = np.zeros(grid.shape, bool)  # True = pomiar z 2022 zamiast 2024
    # nazwy z przedrostkiem 2022_ idą pierwsze, nowsze arkusze je przykrywają
    for p in sorted((RAW / kind).glob("*.asc")):
        d, x, y, cs = read_asc(p)
        if cs > res:  # starszy pomiar bywa rzadszy
            k = round(cs / res)
            d = zoom(d, k, order=0)
            cs = res
        c0 = round((x - E0) / res)
        r0 = round((N1 - (y + d.shape[0] * res)) / res)
        a, b = max(r0, 0), min(r0 + d.shape[0], grid.shape[0])
        c, e = max(c0, 0), min(c0 + d.shape[1], grid.shape[1])
        print(p.name, d.shape, x, y, "->", a, b, c, e, flush=True)
        if a >= b or c >= e:
            continue
        part = d[a - r0:b - r0, c - c0:e - c0]
        view = grid[a:b, c:e]
        view[~np.isnan(part)] = part[~np.isnan(part)]
        old[a:b, c:e][~np.isnan(part)] = p.name.startswith("2022")
    miss = np.isnan(grid)
    print(kind, "braki:", f"{miss.mean():.3%}", "min/max", np.nanmin(grid), np.nanmax(grid))
    if miss.any():
        i = distance_transform_edt(miss, return_distances=False, return_indices=True)
        grid = grid[tuple(i)]
    np.save(CACHE / f"{kind}.npy", grid)
    np.save(CACHE / f"{kind}_2022.npy", old)


def ortho():
    img = Image.new("RGB", (W * 4, H * 4))
    for i in range(5):
        for j in range(5):
            t = Image.open(RAW / f"orto/{i}_{j}.jpg")
            img.paste(t, (i * 2560, (4 - j) * 2688))
    np.save(CACHE / "orto.npy", np.asarray(img))
    img.resize((W // 2, H // 2), Image.BOX).save(CACHE / "orto_podglad.jpg")


if __name__ == "__main__":
    for what in sys.argv[1:]:
        {"nmt": lambda: mosaic("nmt", 1.0), "nmpt": lambda: mosaic("nmpt", 0.5),
         "orto": ortho}[what]()
