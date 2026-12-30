"""Uzupełnia brakujące adresy budynków z usługi UUG GUGiK (najbliższy punkt adresowy)."""
import json
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from common import RAW, boundary

F = RAW / "egib/adresy.json"


def lookup(x, y):
    u = f"https://services.gugik.gov.pl/uug/?request=GetAddressReverse&location=POINT({x:.1f}%20{y:.1f})&srid=2180"
    for n in range(3):
        try:
            r = json.loads(urllib.request.urlopen(u, timeout=8).read())
            a = (r.get("results") or {}).get("1")
            return [a["street"] or a["city"], a["number"], float(a["x"]), float(a["y"])] if a else []
        except Exception:
            time.sleep(1 + n)
    return None


def fill(items):
    """items: lista (id, x, y); zwraca słownik id -> [ulica, numer, x, y]."""
    known = json.loads(F.read_text()) if F.exists() else {}
    todo = [i for i in items if i[0] not in known]
    with ThreadPoolExecutor(4) as ex:
        for i, a in zip(todo, ex.map(lambda i: lookup(i[1], i[2]), todo)):
            if a is not None:
                known[i[0]] = a
    F.write_text(json.dumps(known, ensure_ascii=False))
    return known
