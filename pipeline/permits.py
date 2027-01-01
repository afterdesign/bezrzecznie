"""Pozwolenia i zgłoszenia z GUNB połączone z działkami EGiB.

Paczki GUNB zawierają tylko sprawy zakończone. Sprawy w toku można dopisać ręcznie
w pliku w_toku.csv w głównym katalogu (kolumny: dzialka;data_wniosku;numer;opis), bo wyszukiwarka
GUNB pokazuje je dopiero po przepisaniu kodu z obrazka.
"""
import csv
import datetime
import json
import re

import shapely

from common import CE, CN, OUT, RAW
from egib import read


# Działki podzielone po wydaniu decyzji, gdy z samego numeru nie widać następców (GUNB zna tylko stary numer).
# Podziały typu 623 -> 623/1, 623/2 rozpoznajemy sami.
PODZIALY = {"67/79": ["67/183", "67/184"]}  # bliźniak Bazyliowa 6 i 6A, między 67/78 a 67/80


def rows(name):
    h, r = json.loads((RAW / f"gunb/{name}.json").read_text())
    return [dict(zip(h, x)) for x in r]


def pending_rows():
    """Sprawy w toku wpisane ręcznie; przyjmuje też plik zapisany przez Excela."""
    f = RAW.parent.parent / "w_toku.csv"
    if not f.exists():
        return []
    raw = f.read_bytes()
    try:
        txt = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        txt = raw.decode("cp1250")
    lines = [l for l in txt.splitlines() if l.strip(" ;\t") and not l.startswith("#")]
    out = []
    for n, r in enumerate(csv.DictReader(lines, delimiter=";"), 2):
        r = {k.strip(): (v or "").strip() for k, v in r.items() if isinstance(k, str) and not isinstance(v, list)}
        d = r.get("data_wniosku", "")
        m = re.fullmatch(r"(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})", d)
        d = f"{m[3]}-{int(m[2]):02}-{int(m[1]):02}" if m else d
        try:
            datetime.date.fromisoformat(d)
        except ValueError:
            print(f"UWAGA w_toku.csv, wpis {n - 1}: zła data '{d}', pomijam")
            continue
        if not r.get("dzialka"):
            print(f"UWAGA w_toku.csv, wpis {n - 1}: brak numeru działki, pomijam")
            continue
        out.append({"dzialka": r["dzialka"], "data_wniosku": d, "numer": r.get("numer", ""), "opis": r.get("opis", "")})
    return out


def main():
    cases = {}

    def add(key, parcel, **kw):
        c = cases.setdefault(key, {"p": [], **kw})
        n = parcel.strip()
        if n and n not in c["p"]:
            c["p"].append(n)

    for r in rows("wynik_zachodniopomorskie"):
        add("d" + r["numer_urzad"] + r["numer_gunb"], r["numer_dzialki"], s="wydane", nr=r["numer_decyzji_urzedu"],
            a=r["data_wplywu_wniosku"][:10], b=r["data_wydania_decyzji"][:10], k=r["kategoria"],
            w=r["nazwa_zamierzenia_bud"], n=r["nazwa_zam_budowlanego"].strip())
    for f in ("wynik_zgloszenia_2016_2021", "wynik_zgloszenia_2022_up"):
        for r in rows(f):
            add("z" + r["numer_ewidencyjny_system"], r["numer_dzialki"], s="zgloszenie", nr=r["numer_ewidencyjny_urzad"],
                a=r["data_wplywu_wniosku_do_urzedu"][:10], b="", k=r["kategoria"], w=r["rodzaj_zam_budowlanego"],
                n=r["nazwa_zam_budowlanego"].strip(), st=r["stan"])
    # numer i data już zakończonych spraw; taka sama działka z tą samą datą wniosku znaczy, że sprawa się skończyła
    done = {(p, c["a"]) for c in cases.values() for p in c["p"]}
    pend = pending_rows()
    parcels = {a["NUMER_DZIALKI"]: g for a, g in read("dzialki")
               if a["NUMER_OBREBU"] == "0001" and a["NUMER_JEDNOSTKI"] == "321101_2"}
    for r in pend:
        ps = [d.strip() for d in r["dzialka"].split(",") if d.strip()]
        if any((d, r["data_wniosku"]) in done for d in ps):
            print("UWAGA w_toku.csv: sprawa", r["numer"], "ma już decyzję, można usunąć wiersz")
            continue
        for d in ps:
            if d not in parcels:
                print("UWAGA w_toku.csv: nie ma działki", d, "w obrębie Bezrzecze")
            add("w" + r["numer"] + r["data_wniosku"], d, s="w_toku", nr=r["numer"], a=r["data_wniosku"], b="", k="", w="", n=r["opis"] or "Wniosek o pozwolenie na budowę")
    pending = any(c["s"] == "w_toku" for c in cases.values())
    tree = shapely.STRtree(blds := [g for a, g in read("budynki") if a.get("RODZAJ") != "t"])
    items = sorted(cases.values(), key=lambda c: c["b"] or c["a"], reverse=True)
    def today(n, homes):
        """Dzisiejsze działki dla numeru z decyzji; drobnych robót nie przenosimy na wszystkie działki po podziale."""
        if n in parcels:
            return [n]
        return PODZIALY.get(n) or ([p for p in parcels if p.startswith(n + "/")] if homes and "/" not in n else [])

    used, lost = {}, 0
    for i, c in enumerate(items):
        c["infra"] = 1 if c["k"] in ("VIII", "XXVI", "XXV", "IV", "XXVIII", "XXX") else 0
        hit = {p: n for n in reversed(c["p"]) for p in today(n, c["k"] == "I") if p in parcels}
        lost += not hit
        for p, n in hit.items():
            used.setdefault(p, {})[i] = "" if p == n or p in c["p"] else n
    out = []
    for p, ids in used.items():
        g = parcels[p].simplify(.2)
        has = any(blds[j].intersection(g).area > .5 * blds[j].area for j in tree.query(g))
        c = g.representative_point()
        out.append({"n": p, "c": list(ids), **({"o": {i: n for i, n in ids.items() if n}} if any(ids.values()) else {}), "b": int(has), "at": [round(c.x - CE, 1), round(CN - c.y, 1)], "area": round(g.area),
                    "g": [v for x, y in g.exterior.coords for v in (round(x - CE, 1), round(CN - y, 1))]})
    # numer działki pod każdym budynkiem, w kolejności z buildings.json
    nums, geoms = list(parcels), list(parcels.values())
    pt = shapely.STRtree(geoms)
    under = []
    for b in json.loads((OUT / "buildings.json").read_text())["items"]:
        h = pt.query(shapely.Point(CE + b["c"][0], CN - b["c"][1]), predicate="within")
        under.append(nums[h[0]] if len(h) else "")
    json.dump({"bld": under, "cases": items, "parcels": out, "pending": pending}, open(OUT / "permits.json", "w"), ensure_ascii=False, separators=(",", ":"))
    from collections import Counter
    print("sprawy", len(items), Counter(c["s"] for c in items), "działki na mapie", len(out), "sprawy bez dzisiejszej działki", lost)
    recent = [c for c in items if (c["b"] or c["a"]) >= "2024-01-01"]
    print("od 2024:", len(recent), "bez działki", sum(not any(p in parcels for p in c["p"]) for c in recent), Counter(c["k"] for c in items).most_common(6))


if __name__ == "__main__":
    main()
