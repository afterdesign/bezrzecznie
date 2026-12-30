"""Codzienna aktualizacja: pozwolenia z GUNB, rozkład ZDiTM i terminy wywozu odpadów.

  python aktualizuj.py            pobiera zmienione pliki i przelicza mapę
  python aktualizuj.py --lokalnie tylko przelicza (np. po zmianie w_toku.csv)

Nowy plik zastępuje stary dopiero po sprawdzeniu, a jeśli przeliczenie się nie uda,
na mapie zostają dane z poprzedniego dnia.
"""
import csv
import datetime as dt
import fcntl
import io
import json
import os
import shutil
import subprocess
import sys
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW, OUT = ROOT / "data/raw", ROOT / "web/data"
GUNB = "https://wyszukiwarka.gunb.gov.pl/pliki_pobranie/"
FILES = {
    "gunb/wynik_zachodniopomorskie.zip": GUNB + "wynik_zachodniopomorskie.zip",
    "gunb/wynik_zgloszenia_2016_2021.zip": GUNB + "wynik_zgloszenia_2016_2021.zip",
    "gunb/wynik_zgloszenia_2022_up.zip": GUNB + "wynik_zgloszenia_2022_up.zip",
    "gtfs/gtfs.zip": "https://www.zditm.szczecin.pl/storage/gtfs/gtfs.zip",
}
csv.field_size_limit(10 ** 8)


def log(*a):
    line = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S ") + " ".join(map(str, a))
    print(line, flush=True)
    with open(ROOT / "data/aktualizacja.log", "a", encoding="utf-8") as f:
        f.write(line + "\n")


def fetch(rel, url):
    """Pobiera plik, jeśli serwer ma nowszy. Zwraca ścieżkę tymczasową i ETag albo None.

    Używa systemowego curl, bo ma certyfikaty systemu; magazyn Pythona nie zna urzędu GUNB.
    """
    dst, tmp, tag = RAW / rel, RAW / (rel + ".nowy"), RAW / (rel + ".etag")
    hdr = RAW / (rel + ".naglowki")
    cmd = ["curl", "-sS", "-f", "-L", "-R", "--connect-timeout", "20", "--max-time", "240", "--retry", "3", "--retry-delay", "5",
           "-A", "mapa-3d/1.0", "-D", str(hdr), "-o", str(tmp), "-w", "%{http_code}"]
    if dst.exists() and tag.exists():
        cmd += ["-H", "If-None-Match: " + tag.read_text().strip()]
    tmp.unlink(missing_ok=True)
    p = subprocess.run([*cmd, url], capture_output=True, text=True)
    head = hdr.read_text(errors="replace") if hdr.exists() else ""
    hdr.unlink(missing_ok=True)
    if p.returncode == 0 and p.stdout.strip() == "304":
        tmp.unlink(missing_ok=True)
        return None
    if p.returncode or not tmp.exists():
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"nie udało się pobrać {rel}: {p.stderr.strip() or p.stdout}")
    try:
        with zipfile.ZipFile(tmp) as z:
            bad = z.testzip()
    except zipfile.BadZipFile:
        bad = True
    if bad:
        tmp.unlink()
        raise RuntimeError(f"{rel}: uszkodzone archiwum")
    etag = [l.split(":", 1)[1].strip() for l in head.splitlines() if l.lower().startswith("etag:")]
    return tmp, etag[-1] if etag else None


def village(path):
    """Wiersze GUNB dla obrębu Bezrzecze (321101, obręb 1)."""
    with zipfile.ZipFile(path) as z:
        r = csv.reader(io.TextIOWrapper(z.open(z.namelist()[0]), "utf-8-sig", newline=""), delimiter=";")
        h = next(r)
        i = h.index("jednosta_numer_ew" if "jednosta_numer_ew" in h else "jednostki_numer")
        j = h.index("obreb_numer")
        return [h, [x for x in r if len(x) == len(h) and x[i].startswith("321101") and x[j].lstrip("0") == "1"]]


def accept(rel, new):
    tmp, etag = new
    dst = RAW / rel
    if rel.startswith("gunb"):
        js = dst.with_suffix(".json")
        got = village(tmp)
        old = len(json.loads(js.read_text())[1]) if js.exists() else 0
        if len(got[1]) < old * .8:
            tmp.unlink()
            raise RuntimeError(f"{rel}: podejrzanie mało wierszy ({len(got[1])} zamiast {old}), zostaje stary plik")
        js.write_text(json.dumps(got, ensure_ascii=False))
        log(rel, "wierszy dla wsi:", len(got[1]), "poprzednio:", old)
    else:
        need = {"stops.txt", "trips.txt", "stop_times.txt", "shapes.txt", "calendar.txt", "calendar_dates.txt", "routes.txt"}
        with zipfile.ZipFile(tmp) as z:
            if need - set(z.namelist()):
                tmp.unlink()
                raise RuntimeError("niepełny rozkład GTFS")
        log(rel, "nowy rozkład")
    os.replace(tmp, dst)
    if etag:
        (RAW / (rel + ".etag")).write_text(etag)


def rebuild(script, name, check):
    """Uruchamia skrypt i przywraca poprzedni plik, jeśli wynik jest zły."""
    f, bak = OUT / name, ROOT / "data/cache" / (name + ".bak")
    before = json.loads(f.read_text()) if f.exists() else None
    if f.exists():
        shutil.copy2(f, bak)
    p = subprocess.run([sys.executable, script], cwd=ROOT / "pipeline", capture_output=True, text=True,
                       env={**os.environ, "PYTHONHASHSEED": "0"})  # stała kolejność, żeby bez zmian w danych nie zmieniał się plik
    try:
        if p.returncode:
            raise RuntimeError(p.stderr.strip().splitlines()[-1] if p.stderr.strip() else "błąd")
        after = json.loads(f.read_text())
        check(after)
        for line in p.stdout.splitlines():
            if line.startswith("UWAGA"):
                log(line)
        return before, after
    except Exception as e:
        if bak.exists():
            shutil.copy2(bak, f)
        raise RuntimeError(f"{script}: {e}; przywrócono poprzednie dane") from e


def need(ok, msg):
    if not ok:
        raise ValueError(msg)


def main():
    for d in ("data/cache", "data/raw/gunb", "data/raw/gtfs"):
        (ROOT / d).mkdir(parents=True, exist_ok=True)
    lock = open(ROOT / "data/aktualizacja.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit("Aktualizacja już trwa.")
    errors, changed = [], set()
    if "--lokalnie" not in sys.argv:
        with ThreadPoolExecutor(4) as ex:
            jobs = {rel: ex.submit(fetch, rel, url) for rel, url in FILES.items()}
        for rel, job in jobs.items():
            try:
                new = job.result()
                if new:
                    accept(rel, new)
                    changed.add(rel.split("/")[0])
            except Exception as e:
                errors.append(e)
                log("BŁĄD", e)
    if "gtfs" in changed or "--lokalnie" in sys.argv:
        try:
            rebuild("network.py", "network.json", lambda d: need(d["bus"]["trips"] and d["bus"]["stops"] and d["streets"], "pusty rozkład"))
        except Exception as e:
            errors.append(e)
            log("BŁĄD", e)
    try:
        known = len(json.loads((OUT / "permits.json").read_text())["cases"]) if (OUT / "permits.json").exists() else 0
        before, after = rebuild("permits.py", "permits.json", lambda d: need(len(d["cases"]) > max(300, .9 * known), "za mało spraw"))
        key = lambda c: (c["s"], c["nr"], c["a"])
        seen = {key(c) for c in before["cases"]} if before else set()
        fresh = [c for c in after["cases"] if key(c) not in seen]
        log("sprawy:", len(after["cases"]), "nowe:", len(fresh))
        for c in fresh[:20]:
            log("  +", c["s"], c["b"] or c["a"], "dz.", ", ".join(c["p"]), "-", c["n"])
    except Exception as e:
        errors.append(e)
        log("BŁĄD", e)
    try:  # po budynkach i drogach, bo z nich wynikają miejsca pojemników i trasa
        rebuild("odpady.py", "odpady.json", lambda d: need(sum(len(g[0]) for g in d["grupy"]) >= 40 and len(d["pojemniki"]) > 1000 and d["trasa"], "niepełny kalendarz"))
    except Exception as e:
        errors.append(e)
        log("BŁĄD", e)
    old = json.loads((OUT / "stan.json").read_text()) if (OUT / "stan.json").exists() else {}
    day = lambda rel: dt.date.fromtimestamp((RAW / rel).stat().st_mtime).isoformat() if (RAW / rel).exists() else old.get(rel.split("/")[0])
    (OUT / "stan.json").write_text(json.dumps({"gunb": day("gunb/wynik_zachodniopomorskie.zip"), "gtfs": day("gtfs/gtfs.zip"),
                                              "sprawdzono": dt.datetime.now().isoformat(timespec="minutes"), "ok": not errors}))
    log("gotowe" if not errors else f"zakończone z błędami: {len(errors)}")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
