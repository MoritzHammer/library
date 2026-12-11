# Architektur-Review & Systemstruktur (Paket 8)

## Gesamtbewertung

Die Grundarchitektur (**einzelnes Rust/Axum-Binary + eingebettetes Vanilla-JS/CSS-Frontend + SQLite im WAL-Modus**) passt hervorragend zum Zielprofil (**<= 5 Nutzer, geringe CPU-/RAM-Ressourcen, Docker + Authelia**):

- **RAM-Bedarf:** ~15–25 MB im Leerlauf (kein JVM-, Node-, Python-, Redis- oder Postgres-Overhead).
- **CPU-Last:** Keine lokalen ML-/KI-Modelle, keine Dauer-Polling-Jobs (alle externen APIs wie Wikidata, OpenLibrary, Google Books, RSS laufen strikt on-demand und werden in SQLite gecacht).
- **Deployment:** 1 Container, 1 Volume (`/data`), automatische SQLite-Migrationen beim Start, automatischer CI-Test bei Push auf `main` und Pull Requests, GHCR-Image-Build nur beim Veröffentlichen eines GitHub-Releases (siehe [SETUP.md](../SETUP.md), Abschnitt 7).
- **Abhängigkeiten:** Schlanke `Cargo.toml` (~25 fokussierte Crates), Frontend 100 % Vanilla ES-Module ohne Bundler- oder Framework-Ketten.

## Modulstruktur

### Backend (`src/`)

| Bereich | Module | Verantwortung |
| :--- | :--- | :--- |
| **Kern & HTTP** | `main.rs`, `config.rs`, `state.rs`, `auth.rs`, `error.rs`, `assets.rs`, `net.rs`, `util.rs` | Axum-Router, Tracing/Docker-Logging, Authelia-Header-Auth, SSRF-Schutz, `rust-embed` |
| **Bibliothek & Dateien** | `books.rs`, `shelves.rs`, `covers.rs`, `ingest.rs`, `reader.rs`, `ebook/*`, `transfer.rs` | Bücher, Regale, Cover-Proxy/Cache, EPUB/MOBI-Parser, Browser-Reader, CSV/JSON-Transfer |
| **Sync & Auslieferung** | `opds.rs`, `koreader.rs`, `public_drops.rs` | User-OPDS `/opds/u/{token}`, KOSync + Historie/Sessionen, öffentliche E-Book-Anfragen, Admin-Ablage (`.mobi`-Warnung) & ZIP-Download |
| **Tracking & Auswertung** | `activity.rs`, `stats.rs`, `discover.rs` | Tägliche Leselogs, vergangenheitskompatible Heatmap & Streaks, Multi-Ziele, Kontinente, Reading DNA, Backlog, Empfehlungen & Buchuniversum |
| **Inhalte & Öffentlich** | `quotes.rs`, `feeds.rs`, `public.rs` | Lieblingszitate + Kindle-Clippings, RSS/BookTok-Feeds, öffentliches Profil + Vorschläge + Wunschlisten-Reservierung |
| **Externe Provider** | `providers/{dnb,google,openlibrary,hardcover,itunes,bookcover,wikipedia,series,enrichment,annas,gutendex}.rs` | Metadaten, Cover, Serien-Erkennung, Community-Score & Wikidata-Fakten |
| **REST-Handler** | `api/{mod,books,extra,search,stats}.rs` | Dünne HTTP-Adapter zwischen Axum und den Fachmodulen |

### Datenbank (`migrations/0001` bis `0014`)

SQLite läuft im WAL-Modus mit `FOREIGN KEY`-Enforcement. Die 14 inkrementellen Migrationen sind rückwärtskompatibel und decken alle Tabellen sauber ab (`users`, `books`, `book_files`, `reading_states`, `reading_sessions`, `reading_logs`, `shelves`, `shelf_books`, `reading_goals`, `book_quotes`, `rss_feeds`, `rss_items`, `book_suggestions`, `wishlist_reservations`, `koreader_sync`, `koreader_sync_history`, `duplicate_dismissals`, `public_book_requests`, `public_drop_files`, `author_geo`, `book_enrichment`, `book_score_cache`).

### Frontend (`web/js/`)

| Datei | Rolle |
| :--- | :--- |
| `api.js` | Zentraler Fetch-Client für alle `/api/*`-Endpunkte |
| `app.js` | Router, Übersicht, Buchdetail, Regale-/Tools-/Add-Modals |
| `modals.js` | Ausgelagerte Feature-Modals: E-Reader-Manager, Drop-Box, KOReader-Plugin & Überrasch-mich |
| `dashboard.js` | Minimalistisches „Heute“-Dashboard (`#/dashboard`) |
| `discover.js` | Regelbasierte Empfehlungen & SVG-Buchuniversum (`#/discover`) |
| `stats.js` | GitHub-Heatmap, Streaks, Multi-Ziele, Reading DNA, Backlog & Diagramme (`#/stats`) |
| `quotes.js` | Zitate-Tab & Kindle-Clippings-Import (`#/quotes`) |
| `feeds.js` | RSS-/BookTok-Feeds-Tab (`#/feeds`) |
| `public.js` | Öffentliche Bibliotheks- und Wunschlisten-Ansicht (`/`, `/u/{user}`) |
| `reader.js`, `scanner.js` | EPUB-Reader & mobiler ISBN-Kamera-Scanner |
| `sw.js` | Offline-PWA Service Worker (Shell-, Cover- & Read-Only-API-Cache) |

## Umgesetzte Strukturverbesserungen (Paket 8)

1. **CI-Qualitätstor in `.github/workflows/docker.yml`:** Vor jedem Docker-Build & GHCR-Push laufen automatisch `scripts/check-js.sh` (jede Datei unter `web/js/` und `web/sw.js` einzeln, Node-Version aus `.nvmrc`), `cargo test` (inkl. Cargo-Cache) und die Playwright-Smoke-Tests unter `tests/e2e/` (390 px und Desktop, isolierte Fixtures, gemockte API).
2. **Modularisierung von `web/js/app.js`:** E-Reader-Auslieferung, KOReader-Plugin-Manager und Überrasch-mich wurden sauber in `web/js/modals.js` ausgelagert (~500 Zeilen weniger in `app.js`).
3. **Dokumentation synchronisiert:** `README.md` und diese Architektur-Übersicht entsprechen dem aktuellen Stand aller 8 Pakete.

## Import (`src/ingest.rs`)

- Ein neues Buch und sein Dateieintrag werden in einer Transaktion geschrieben; die Datei wird währenddessen nach `books/{book_id}/{file_id}.{ext}` gelegt. Scheitert Ordneranlage, Verschieben/Kopieren oder der Insert, wird zurückgerollt und die neue Datei samt neu angelegtem, leerem Ordner entfernt. Bestehende Bücher und Dateien bleiben unverändert; der Fehler geht an den Aufrufer.

## Reader-Fortschritt (`src/api/extra.rs`, `web/js/progress-sync.js`)

- `GET .../chapter/{idx}` ist rein lesend und darf aus dem Service-Worker-Cache kommen.
- Gespeichert wird nur per `PUT /api/books/{id}/reader-progress` mit `chapter`, `total_chapters`, `client_updated_at` (Zeitpunkt des Lesens) und optional `force`. Ist der Serverstand neuer und zeigt auf ein anderes Kapitel (z. B. von KOReader), antwortet der Server `409` mit dem Serverstand statt zu überschreiben.
- Der Browser merkt jeden Stand zuerst in `localStorage` (`mh_reader_pending_v1`) vor; erst die Bestätigung entfernt ihn. Übertragen wird beim Kapitelwechsel, beim App-Start, bei `online` und bei Rückkehr in den Tab. Der Reader zeigt „gespeichert“, „vorgemerkt“ oder einen Konfliktdialog.

## Nachtlauf (`src/jobs.rs`)

- Ein 1-Minuten-Takt prüft per `scheduler_decision`, ob der Tageslauf fällig ist: ab der eingestellten Uhrzeit (`nightly_job_time`, Standard `03:00`, `off` deaktiviert), solange für den lokalen Tag kein Erfolg gespeichert ist. Kein Zeitfenster: Nach einem Neustart wird ein verpasster Lauf nachgeholt; mehrere verpasste Tage ergeben einen Lauf.
- Gespeichert werden getrennt: letzter Versuch (`nightly_last_attempt_at`), Versuche pro Tag (`nightly_attempts`), letzter Erfolg (`nightly_last_run_date`) und letzter Fehler (`nightly_last_error`). Sichtbar unter Tools > Nacht-Jobs.
- Zur Wartung gehört der Integritätscheck für Importe (`ingest::check_import_integrity`): Unreferenzierte Dateien unter `books/`, älter als 1 Stunde, wandern nach `DATA_DIR/quarantine/import-YYYY-MM-DD/`; Dateieinträge ohne Datei werden nur gemeldet.
- Erfolg heißt: Ablage-Bereinigung, SQLite-Backup und Integritätscheck ohne Fehler. Sonst bis zu 3 Versuche pro Tag im Abstand von 30 Minuten. Ein belegter Queue-Lock (manueller Lauf) zählt nicht als Versuch; der Lock verhindert parallele Läufe.

## Empfohlene nächste Ausbaustufen (nur bei weiterem Wachstum)

- **Frontend-Split (optional):** Sollten weitere große Views hinzukommen, lassen sich `renderBookDetail` (`web/js/detail.js`) und `openToolsModal`/`openAddModal` (`web/js/tools.js`) nach demselben Muster wie `modals.js` ohne Build-Tool auslagern.
- **SQLite-Backup:** Ein täglicher Cron/Host-Job mit `sqlite3 /data/library.sqlite ".backup /backups/library.sqlite"` sichert die Datenbank konsistent im laufenden Betrieb (WAL-sicher).
- **Keine Framework-Migration nötig:** Ein Wechsel zu React/Next.js oder einer externen Datenbank würde den Speicherbedarf vervielfachen, ohne bei <= 5 Nutzern funktionalen Mehrwert zu bringen.
