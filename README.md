# Bezrzecze z góry

Mapa 3D wsi Bezrzecze (gmina Dobra, obręb `321101_2.0001`) w stylu gier Pokémon z 3DS (miękkie 3D), rysowana w przeglądarce z otwartych danych.

## Uruchomienie

```bash
python3 -m http.server 8123 -d web
```

Potem otwórz http://localhost:8123. Strona jest statyczna i nie wymaga budowania.

## Przeliczenie danych

Surowe pliki leżą w `data/raw` (ok. 0,9 GB; w repozytorium są tylko `egib` i `osm`, potrzebne do codziennej aktualizacji). Środowisko: Python 3.12 z `pipeline/requirements.txt`.

```bash
cd pipeline && python rasters.py nmt nmpt orto && python land.py && python buildings.py && python network.py && python permits.py && python fences.py
```

| Skrypt | Co robi |
|---|---|
| `rasters.py` | skleja arkusze NMT, NMPT i kafle ortofotomapy na zakres mapy |
| `land.py` | teren, pokrycie, drzewa z różnicy NMPT − NMT, miejsca, przelicznik GPS |
| `egib.py` | czyta budynki i działki z ewidencji (GML z WFS) |
| `addresses.py` | dobiera brakujące adresy z usługi GUGiK |
| `buildings.py` | bryły budynków i kształt dachów dopasowany do NMPT |
| `network.py` | sieć ulic dla aut, nazwy ulic, trasy i rozkład autobusów z GTFS |
| `odpady.py` | terminy wywozu, pojemniki i trasa śmieciarki |
| `poprawki.py` | ręczne poprawki: zmienione nazwy, ukończone budowy, basen Dobra Fala |
| `places.py` | sklepy, szyldy i części nowego kościoła |
| `permits.py` | pozwolenia i zgłoszenia z GUNB połączone z działkami |
| `fences.py` | umowne ogrodzenia panelowe z granic działek z domami, z przerwą na bramę |

Wygląd: `web/art.js` maluje tekstury terenu i buduje drzewa, `web/app.js` składa scenę. Wcześniejsza wersja pikselowa leży w `wersje/pixel`; żeby do niej wrócić, skopiuj jej pliki do `web`.

## Źródła

- Ewidencja gruntów i budynków: WFS powiatu polickiego `https://wgkik.policki.pl/police-egib`, kopia w `data/raw/egib`
- `data/raw/osm/osm.json`: Overpass, zapytanie w `data/raw/q.txt` (© OpenStreetMap, ODbL)
- `data/raw/nmt`, `nmpt`: arkusze GUGiK, listy adresów w plikach `data/raw/curl*.cfg`
- `data/raw/orto`: WMS GUGiK HighResolution, 25 cm, adresy w `data/raw/orto.cfg`
- `data/raw/boundary.wkt`: granica obrębu z ULDK
- `data/raw/gtfs/gtfs.zip`: rozkład ZDiTM Szczecin
- `data/raw/gunb`: paczki RWDZ z https://wyszukiwarka.gunb.gov.pl/pobranie.html
- Na żywo, prosto z przeglądarki: pozycje autobusów i odjazdy z ZDiTM, pogoda z Open-Meteo

Pliki list można pobrać ponownie przez `curl -Z --parallel-max 3 -K <lista>` z głównego katalogu. Serwery GUGiK zrywają połączenia przy większym ruchu.

## Codzienna aktualizacja

```bash
.venv/bin/python pipeline/aktualizuj.py
```

Pobiera pliki GUNB i rozkład ZDiTM, tylko jeśli się zmieniły, sprawdza je i przelicza mapę. Przy błędzie zostają poprzednie dane. Przebieg i lista nowych spraw są w `data/aktualizacja.log`.

Żeby uruchamiała się sama codziennie o 6:30 (macOS):

```bash
sed "s|/SCIEZKA/DO/PROJEKTU|$PWD|" pipeline/pl.bezrzecze.aktualizacja.plist > ~/Library/LaunchAgents/pl.bezrzecze.aktualizacja.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/pl.bezrzecze.aktualizacja.plist
```

Wyłączenie: `launchctl bootout gui/$(id -u)/pl.bezrzecze.aktualizacja` i usunięcie pliku z `~/Library/LaunchAgents`.

## Publikacja

`.github/workflows/mapa.yml` po każdej zmianie na gałęzi `main` i codziennie rano aktualizuje dane, zapisuje je w repozytorium i publikuje folder `web` na GitHub Pages. Sprawy w toku można dopisać do `w_toku.csv` wprost na GitHubie. Gdy aktualizacja działa na GitHubie, tej na Macu nie trzeba. Przed pracą na komputerze zrób `git pull`.

Domena: w OVH, strefa DNS `bezrzecznie.pl`.

| Subdomena | Typ | Wartość |
|---|---|---|
| (pusta) | A | 185.199.108.153, 185.199.109.153, 185.199.110.153, 185.199.111.153 |
| (pusta) | AAAA | 2606:50c0:8000::153, 2606:50c0:8001::153, 2606:50c0:8002::153, 2606:50c0:8003::153 |
| www | CNAME | afterdesign.github.io. |

Obrazek do podglądu linków, `web/social.png`, powstaje z `social/bezrzecznie.html` w repozytorium `afterdesign.github.io`.

Wpisy MX i SPF dotyczą poczty i zostają bez zmian.

## Wywóz odpadów

Karta budynku pobiera terminy ulicy na bieżąco z https://malinowski.dev/odpady-kalendarz/ (`index.json` i pliki `.ics`). Ulice są dopasowywane po nazwie; Doliny Słońca nie ma w kalendarzu.

`pipeline/odpady.py` zapisuje terminy całej wsi, miejsca pojemników przed domami i trasę śmieciarki do `web/data/odpady.json`. Uruchamia go codzienna aktualizacja, a po przebudowie budynków trzeba go włączyć ręcznie. Trasa jest symulacją: start o 7:00, zawsze do najbliższego nieobsłużonego odcinka.

## Sprawy w toku

Pliki GUNB zawierają tylko sprawy zakończone, a wyszukiwarka spraw w toku jest chroniona kodem CAPTCHA. Wyniki sprawdzone ręcznie wpisz do `w_toku.csv` w głównym katalogu (może być w Excelu lub Numbers), a potem uruchom:

```bash
.venv/bin/python pipeline/aktualizuj.py --lokalnie
```

Działki pojawią się na pomarańczowo. Skrypt wypisze błędne daty i nieznane działki, a sprawę, która ma już decyzję, pominie.

## Podzielone działki i linki do budynków

GUNB zna numer działki z dnia decyzji. Podziały typu 623 → 623/1, 623/2 `permits.py` rozpoznaje sam (tylko dla budowy domów), pozostałe wpisz w słowniku `PODZIALY` w tym pliku.

Link do budynku ma postać `https://bezrzecznie.pl/#dom=bazyliowa-6a`. Budynki bez adresu lub z powtórzonym adresem mają `#dom=nr-…` z numerem z ewidencji.

## Sklepy i budynki charakterystyczne

`pipeline/places.py` zawiera kolory szyldów, rodzaje lokali i podział nowego kościoła na części. Lokale pochodzą z OpenStreetMap: brakujący sklep najlepiej dodać tam. Zmianę nazwy, lokale spoza OSM (w kolejności na ścianie) i wycięte drzewa wpisz w `pipeline/poprawki.py`.

Po ponownym złożeniu arkuszy wysokości (`rasters.py nmt nmpt`) uruchom `pipeline/poprawki.py`, który zasypuje wykop po budowie basenu. Logo basenu jest w `web/logo/`.

## Uproszczenia

- Dach to jedna z postaci: płaski, jednospadowy, dwuspadowy, czterospadowy. Złożone dachy są przybliżone.
- Zachodni skraj ma pomiar wysokości z kwietnia 2022, reszta z września 2024. Nowsze domy mają bryłę szacunkową z liczby kondygnacji.
- Kolory ścian, okna i światła w oknach są umowne.
- Ogrodzenia wokół domów są umowne: biegną po granicach działek. Płoty z OpenStreetMap mają pierwszeństwo.
- Auta to symulacja: ich liczba zależy od pory dnia, ale nie pochodzi z pomiaru ruchu.
- W trybie własnym autobusy jadą według rozkładu na dziś, z położeniem między przystankami wyliczonym z czasu.

## Linki do GUNB

Karta działki linkuje do niej na mapie GUNB (`/mapa/?parcel=321101_2.0001.<nr>`). Pliki GUNB nie zawierają adresów pojedynczych spraw.
