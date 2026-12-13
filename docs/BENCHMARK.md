# Katalogwachstum und Leistungsbudgets (T12)

Dieses Dokument fasst die reproduzierbaren Messungen für das Katalogwachstum (350, 1.000 und 5.000 Bücher) sowie die daraus abgeleiteten Optimierungen und Budgets zusammen.

## 1. Referenzsystem

| Komponente | Spezifikation |
| :--- | :--- |
| CPU | `Intel(R) Xeon(R) CPU @ 2.30GHz`, `x86_64`, 2 vCPUs (1 Socket, 2 Kerne, 1 Thread/Kern, KVM) |
| Arbeitsspeicher | 7,8 GiB RAM, 8,0 GiB Swap |
| Betriebssystem | Linux `6.18.65` (`x86_64`, Ubuntu 24.04) |
| Rust / Cargo | `rustc 1.100.0` (2026-11-09), `cargo 1.100.0` (2026-11-05) |
| SQLite | `3.46.0` (eingebettet über `sqlx 0.8.6` / `libsqlite3-sys 0.30.1`, WAL-Modus) |
| Messprofil | `cargo test` (`[unoptimized + debuginfo]`), 1 Warmup-Lauf + 9 Messläufe je Stufe |

## 2. Reproduktion

Backend-Messung (isolierte SQLite-Datenbanken pro Stufe mit je 4 Regalen, 8 Genres, ~30 % Serienzuordnung, gemischten Lesestati/Besitzarten, E-Book-Dateieinträgen, ~20 % Zitaten sowie 20 Büchern eines zweiten Nutzers, davon 10 geteilt):

```bash
cargo test --offline benchmark_catalog_growth_350_1000_5000 -- --ignored --nocapture
```

Frontend-DOM-Budget und Suche über den gesamten Bestand (350 Fixture-Bücher auf Mobile 390 px und Desktop):

```bash
(cd tests/e2e && npx playwright test catalog-scale.spec.mjs)
```

Der reguläre CI-Lauf enthält zudem den schnellen Smoke-Test `books::bench_tests::benchmark_smoke_350_books` innerhalb von `cargo test`.

## 3. Gemessene Werte (Backend, Payload, Speicher)

Alle Zeitangaben stammen aus der oben genannten Debug-Ausführung (1 Warmup + 9 Läufe, `PRAGMA wal_checkpoint(TRUNCATE)` nach dem Seeding).

| Kennzahl | 350 Bücher | 1.000 Bücher | 5.000 Bücher |
| :--- | ---: | ---: | ---: |
| Seed-Dauer | 346,4 ms | 883,8 ms | 3.561,4 ms |
| SQLite-Dateigröße | 776,0 KiB | 1.324,0 KiB | 4.504,0 KiB |
| `books::list_own` (`p50` / `mean` / `max`) | 33,29 / 33,79 / 36,84 ms | 100,18 / 108,44 / 134,54 ms | 500,69 / 511,81 / 571,63 ms |
| `books::list(All)` (`p50` / `mean` / `max`) | 35,22 / 35,32 / 38,65 ms | 102,73 / 107,05 / 138,31 ms | 494,50 / 506,35 / 588,38 ms |
| `/api/books` JSON-Payload (unkomprimiert) | 271.854 B (265,5 KiB / 0,26 MiB) | 776.496 B (758,3 KiB / 0,74 MiB) | 3.882.401 B (3.791,4 KiB / 3,70 MiB) |
| JSON-Serialisierung (`p50` / `mean`) | 21,96 / 22,32 ms | 63,97 / 63,84 ms | 315,24 / 318,34 ms |
| `stats::compute` (`p50` / `mean`) | 18,03 / 18,26 ms | 43,54 / 45,52 ms | 219,76 / 216,16 ms |
| `quotes::list_quotes` (70 / 200 / 1.000 Zitate) | 2,45 / 2,57 ms (27,4 KiB) | 6,72 / 6,86 ms (78,2 KiB) | 41,19 / 40,92 ms (391,9 KiB) |
| `public::partition_catalog` (`p50` / `mean` / `max`) | 41,14 / 41,22 / 43,76 ms | 116,34 / 117,24 / 134,23 ms | 614,01 / 611,44 / 628,48 ms |
| Prozessspeicher `VmRSS` / `VmHWM` | 27.320 / 27.320 KiB (~26,7 MiB) | 32.052 / 34.272 KiB (~33,5 MiB) | 79.088 / 79.088 KiB (~77,2 MiB) |

## 4. Vorher-/Nachher-Vergleich DOM-Knoten (Frontend)

### Ausgangslage (vor T12)

`web/js/app.js` renderte in der Raster-Ansicht sowie im Abschnitt „Alle Bücher“ der Regale-Übersicht stets alle gefilterten Bücher auf einmal in das DOM. Jede Buchkarte (`renderBookCard`) erzeugt im Schnitt ~15 HTML-Element-Knoten (~26 DOM-Knoten inklusive Textknoten). Zudem baute jede Tipp-Eingabe im Suchfeld die komplette Toolbar inklusive Eingabefeld neu auf.

### Gezielte Optimierung

1. **Inkrementelles Rendern (`web/js/app.js`):**
   - Regale-Übersicht (`SHELF_GRID_INITIAL = 24`, `SHELF_GRID_STEP = 60`): initial 24 Karten im Gesamtraster (plus je max. `SHELF_PREVIEW_LIMIT = 8` Karten in den oberen Regalen), schrittweises Anhängen über `#overview-grid-more` (`insertAdjacentHTML`) mit Fokus auf die erste neu geladene Karte.
   - Raster-Ansicht und aktive Filter (`GRID_INITIAL = 120`, `GRID_STEP = 120`): initial maximal **120 Karten** statt des gesamten Bestands, weiteres Nachladen in 120er-Schritten.
   - Suche, Sortierung und Zähler (`N von M`) arbeiten weiter über den vollständigen geladenen Bestand `state.books`; ein Treffer auf Buch Nr. 349 wird sofort angezeigt (`tests/e2e/catalog-scale.spec.mjs`).
2. **Partielle Aktualisierung bei Suche (`updateOverviewContent`):**
   - Bei Eingabe in `#filter-q` wird nur `#overview-content` ersetzt, sodass Toolbar, Filterzustand und Eingabefokus ohne Neuaufbau erhalten bleiben.

### Vorher / Nachher (Karten-Elemente im Raster)

| Kataloggröße | Vorher (unbegrenztes Raster) | Nachher Raster-Initialbatch (120 Karten) | Nachher Regale-Raster (24 Karten) | Öffentliche Ansicht (`public.js`, T08) |
| :--- | ---: | ---: | ---: | ---: |
| 350 Bücher | 5.250 Elem. (~9.100 DOM-Knoten) | 1.800 Elem. (Einsparung -65,7 %) | 360 Elem. (Einsparung -93,1 %) | 50 Karten (~700 Elem.) |
| 1.000 Bücher | 15.000 Elem. (~26.000 DOM-Knoten) | 1.800 Elem. (Einsparung -88,0 %) | 360 Elem. (Einsparung -97,6 %) | 82 Karten (~1.148 Elem.) |
| 5.000 Bücher | 75.000 Elem. (~130.000 DOM-Knoten) | 1.800 Elem. (Einsparung -97,6 %) | 360 Elem. (Einsparung -99,5 %) | 282 Karten (~3.948 Elem.) |

Hinweis: Bei der öffentlichen Ansicht (`public::partition_catalog`) sind im Fixture 5 % der Bücher im Status `reading` (18 / 50 / 250 Bücher), die ungekürzt vor dem auf 24 Bestandskarten und 8 Wünsche begrenzten Rest gerendert werden.

## 5. Bewertung und überprüfbare Budgets

Für das Zielprofil (`<= 5` Nutzer, typische Bestände von 350 bis 1.000 Büchern) bleiben die Ladezeiten und Payloads mit ~33 bis ~100 ms Query-Zeit (unoptimiertes Debug-Profil) und ~266 bis ~758 KiB JSON-Payload deutlich unter der Schwelle, die eine Umstellung auf serverseitige Pagination oder Suchindizes rechtfertigen würde. Eine Voll-Migration auf serverseitige Suche/Pagination würde die Offline-Fähigkeit der Übersicht und die Sofort-Filterung verkomplizieren und ist erst ab Beständen deutlich über 5.000 Büchern nötig.

Festgelegte, prüfbare Budgets für den Regelbetrieb:

| Bereich | Messgröße | Budget | Verifikation |
| :--- | :--- | :--- | :--- |
| Frontend DOM (`app.js`) | Gesamtzahl `document.querySelectorAll('*').length` beim Erstrender (Regale und Raster) | `<= 2.500` Elemente | `tests/e2e/catalog-scale.spec.mjs` |
| Frontend Raster-Initialbatch | Initial gerenderte `.book-card`-Elemente im Raster / in Regalen | `<= 120` (Raster) / `<= 24` (Regale) | `tests/e2e/catalog-scale.spec.mjs` |
| API-Payload `/api/books` | Unkomprimierte JSON-Antwort | `< 1 MiB` bis 1.000 B. / `< 4 MiB` bis 5.000 B. | `books::bench_tests` |
| Backend-Abfrage `books::list_own` | `p50`-Antwortzeit im Debug-Testprofil auf Referenzsystem | `<= 150 ms` bis 1.000 B. / `<= 600 ms` bis 5.000 B. | `books::bench_tests` |
| Backend-Speicher | Maximaler RSS-Verbrauch (`VmHWM`) bis 5.000 Bücher | `<= 100 MiB` | `books::bench_tests` |
