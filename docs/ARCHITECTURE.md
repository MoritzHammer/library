# Architektur und Systemstruktur

Dieses Dokument beschreibt den **Ist-Zustand**. Offene Aufgaben stehen ausschließlich in [TODO.md](../TODO.md), Befunde in [FINDINGS.md](../FINDINGS.md). Zahlen, die schnell veralten (Anzahl Migrationen, Crates, Zeilen), stehen bewusst nicht hier; sie ergeben sich aus `migrations/`, `Cargo.toml` und dem Repository.

## Leitplanken

- **Zielprofil:** höchstens fünf Nutzer, ressourcenarme Hardware, Docker hinter Authelia.
- **Stack:** ein Rust/Axum-Binary, SQLite im WAL-Modus, eingebettetes Vanilla-JS (ES-Module) und CSS über `rust-embed`. Kein Frontend-Buildstep, keine zusätzlichen Dienste.
- **Externe Abrufe** (Wikidata, OpenLibrary, Google Books, Cover) laufen bei Bedarf und werden in SQLite gecacht. Hintergrundarbeit beschränkt sich auf den Nachtlauf, den optionalen BookDrop-Inbox-Scan und begrenzte Cover-Nachladungen.

## Modulstruktur

### Backend (`src/`)

| Bereich | Module | Verantwortung |
| :--- | :--- | :--- |
| Kern & HTTP | `main.rs`, `config.rs`, `state.rs`, `auth.rs`, `error.rs`, `assets.rs`, `net.rs`, `util.rs` | Router, Logging, Authelia-Header-Auth, SSRF-Schutz, eingebettete Assets; `main.rs` enthält auch den Wartungsbefehl `verify-restore` |
| Bibliothek & Dateien | `books/` (Untermodule je Fachbereich, `mod.rs` re-exportiert), `shelves.rs`, `covers.rs`, `ingest.rs`, `reader.rs`, `ebook/*`, `transfer.rs` | Bücher und Lesestände, Regale und Ziele, Cover, Import mit Konsistenzschutz und Integritätscheck, EPUB/MOBI, Browser-Reader und dessen Fortschritt, CSV/JSON-Import und -Export |
| Betrieb | `jobs/` (Untermodule), `backup_verify.rs` | Nachtlauf (Queue, Ablage-Bereinigung, SQLite-Snapshot, Integritätscheck, Scheduler mit Nachholen und Wiederholungen), Restore-Prüfung |
| Sync & Auslieferung | `opds.rs`, `koreader.rs`, `public_drops.rs` | OPDS je Nutzer, KOSync mit Historie, öffentliche Anfragen und Admin-Ablage |
| Tracking & Auswertung | `activity.rs`, `stats.rs`, `discover.rs` | Leselogs, Heatmap und Streaks, Ziele (`goal_progress` als einzige Quelle für Jahresziele), Reading DNA, Empfehlungen mit Reihenfolge der Bände, Buchuniversum |
| Inhalte & Öffentlich | `quotes/`, `public/`, `circle/` | Zitate und Kindle-Clippings, öffentliches Profil, Vorschläge, Wunschlisten-Reservierung |
| Bestenlisten | `booklists.rs`, `booklists/*.json` | Eingebettete Top-100-Listen, Abgleich mit der Bibliothek (ISBN, sonst Titel und Nachname), Startseiten-Regale und Listencover |
| Teilen | `shares.rs`, `qr.rs` | Öffentliche Buchseite `/s/{token}` mit Download und QR-Code; Zitate unter `/s/q/{token}`; eigener QR-Encoder ohne Abhängigkeit |
| Regale teilen | `shelf_shares.rs` | Öffentliche Regale `/s/r/{token}`: Lesejahr, Top 10, Regal, Tag, Reihe, Genre, Autor, Listen |
| Externe Provider | `providers/*` | Metadaten, Cover, Reihen, Community-Score, Wikidata |
| REST-Handler | `api/{mod,books,extra,search,stats}.rs` | Dünne Adapter zwischen Axum und den Fachmodulen |
| Sichtbarkeit & Protokoll | `visibility.rs`, `audit.rs` | Strikte Nutzer-Isolation (Besitzer, Freigabe, Filter) und Protokoll von Löschungen und Zusammenführungen |
| Tests | `test_support.rs` | Gemeinsame isolierte Testumgebung (eigene DB und DATA_DIR, keine Netzabrufe) |

### Datenbank (`migrations/`)

SQLite im WAL-Modus mit `FOREIGN KEY`-Enforcement. Migrationen sind nummeriert, laufen beim Start automatisch und werden nur ergänzt, nie geändert. Einstellungen des Nachtlaufs liegen als Schlüssel-Wert-Paare in `app_settings`. Die Tabellen `rss_feeds` und `rss_items` sind seit dem Entfernen des Feeds-Bereichs (T23) ungenutzt; ihre Daten bleiben erhalten.

### Frontend (`web/js/`)

| Datei | Rolle |
| :--- | :--- |
| `api.js` | Fetch-Client für `/api/*` |
| `app.js` | Router, Übersicht, Buchdetail, Regale-, Tools- und Hinzufügen-Dialoge |
| `modals.js` | Ausgelagerte Dialoge (Nacht-Jobs und Backups, Ablage, Dubletten, Überrasch mich) |
| `dashboard.js`, `stats.js`, `goals.js` | Heute-Dashboard, Statistik; `goals.js` berechnet Jahresziel-Fortschritt für beide |
| `discover.js`, `quotes.js` | Empfehlungen und Buchuniversum, Zitate |
| `public.js` | Öffentliche Startseite und Nutzerseiten (Bereichsnavigation, begrenzte Startmenge) |
| `audiobook*.js` | Hörbuch: Sprachausgabe im Worker auf dem Gerät (Piper, espeak-ng, lamejs), Audio als MP3-Stücke in IndexedDB. Die CSP erlaubt dafür `'wasm-unsafe-eval'` (nur WebAssembly, kein `eval`) |
| `reader.js`, `progress-sync.js` | EPUB-Reader; explizites Speichern des Fortschritts mit Offline-Warteschlange und Konfliktdialog |
| `dates.js`, `brand.js` | Einheitliches Datumsformat `TT/MM/JJJJ`; Logo und Favicon-Wechsel |
| `scanner.js`, `zip.js` | ISBN-Kamera-Scanner, ZIP-Prüfung im Browser |
| `../sw.js` | Service Worker: Shell-, Cover- und lesender API-Cache. Schreibende Anfragen werden nie gecacht. |

## Wichtige Abläufe

### Import (`src/ingest.rs`)

- Neues Buch und Dateieintrag werden in einer Transaktion geschrieben; die Datei wird währenddessen nach `books/{book_id}/{file_id}.{ext}` gelegt. Scheitert Ordneranlage, Verschieben/Kopieren oder der Insert, wird zurückgerollt und die neue Datei samt neu angelegtem, leerem Ordner entfernt. Bestehende Bücher und Dateien bleiben unverändert; der Fehler geht an den Aufrufer.
- `check_import_integrity` verschiebt unreferenzierte Dateien unter `books/` (älter als 1 Stunde) nach `DATA_DIR/quarantine/import-YYYY-MM-DD/` und meldet Dateieinträge ohne Datei. Er ist wiederholbar und läuft im Nachtlauf.

### Reader-Fortschritt (`src/books/progress.rs`, `src/reader/position.rs`, `web/js/reader-position.js`, `web/js/progress-sync.js`)

- `GET .../chapter/{idx}` ist rein lesend und darf aus dem Service-Worker-Cache kommen.
- Gespeichert wird nur per `PUT /api/books/{id}/reader-progress` mit `chapter`, `total_chapters`, `page`, `client_updated_at` (Zeitpunkt des Lesens), `base_updated_at` (letzte Bestätigung) und optional `force`. Ist der Serverstand neuer und zeigt auf eine andere Seite (z. B. von KOReader), antwortet der Server `409` mit dem Serverstand.
- Führend ist `current_page`, nicht `current_chapter`: Von Hand oder per KOReader gesetzte Seiten bestimmen den Einstieg. `reader-position.js` rechnet Seite und Textstelle ineinander um, mit der Seitenliste des EPUBs (`toc.pages`), wenn deren letzte Seite höchstens 10 % von `page_count` abweicht, sonst gleichmäßig über die Textlänge (`toc.chapters[].chars`). Öffnen ändert die Seite nicht, erst das Scrollen.
- Der Kapitelrahmen hat `sandbox="allow-same-origin"`, damit die App die Scrollposition lesen kann. `allow-scripts` darf nie dazukommen: Beides zusammen hebt die Abschottung auf.
- Der Browser merkt jeden Stand zuerst in `localStorage` (`mh_reader_pending_v1`) vor; erst die Bestätigung entfernt ihn. Übertragen wird beim Kapitel- und Seitenwechsel, beim App-Start, bei `online` und bei Rückkehr in den Tab.

### Bestenlisten (`src/booklists.rs`)

- Listen liegen als JSON unter `src/booklists/` (Felder `id`, `title`, `source_label`, `source_url`, `language`, `ranked`, `entries` mit `rank`, `title`, `author`, optional `year` und `isbn`) und werden per `include_str!` eingebettet. Einmal geparst (`OnceLock`).
- Neue Liste ergänzen: JSON-Datei anlegen und eine Zeile in `SOURCES` (`src/booklists.rs`) eintragen. `"pending": true` blendet die Liste mit „Liste folgt“ ein, bis die Einträge da sind.
- Abgleich mit eigenen Büchern: erst ISBN, sonst Schlüssel aus Titel (ohne Untertitel, Artikel und Diakritika) und Nachname des ersten Autors. Ein Eintrag gehört höchstens einem Buch; Wunschbücher zählen nicht als Besitz.
- Listencover (Tabelle `booklist_covers`) werden beim Start und danach einmal täglich im Hintergrund aufgelöst, höchstens 120 je Lauf, über die Cover-Semaphore. Fehlschläge werden mit wachsendem Abstand wiederholt, nach fünf Versuchen nicht mehr.

### Nachtlauf (`src/jobs/`, Scheduler in `scheduler.rs`, Lauf in `run.rs`)

- Ein 1-Minuten-Takt prüft per `scheduler_decision`, ob der Tageslauf fällig ist: ab der eingestellten Uhrzeit (`nightly_job_time`, Standard `03:00`, `off` deaktiviert), solange für den lokalen Tag kein Erfolg gespeichert ist. Ein Neustart holt einen verpassten Lauf nach; mehrere verpasste Tage ergeben einen Lauf.
- Getrennt gespeichert: letzter Versuch (`nightly_last_attempt_at`), Versuche pro Tag (`nightly_attempts`), letzter Erfolg (`nightly_last_run_date`), letzter Fehler (`nightly_last_error`). Sichtbar unter Tools > Nacht-Jobs.
- Erfolg heißt: Ablage-Bereinigung, SQLite-Snapshot (`VACUUM INTO` nach `backups/`) und Integritätscheck ohne Fehler. Sonst bis zu 3 Versuche pro Tag im Abstand von 30 Minuten. Ein belegter Queue-Lock zählt nicht als Versuch; der Lock verhindert parallele Läufe.

### Backup und Restore

Gesamtbackup (Snapshot plus Medien oder kontrollierter Stopp), externe Kopie, Restore in ein leeres Volume und Prüfung mit `library verify-restore` sind in [SETUP.md](../SETUP.md), Abschnitt 6 beschrieben. Der JSON-/CSV-Export ist kein Backup.

## Qualitätssicherung

- CI (`.github/workflows/docker.yml`): `scripts/check-js.sh` (jede JS-Datei einzeln, Module ausdrücklich als ESM; Node-Version aus `.nvmrc`), `cargo test`, Playwright-Smoke-Tests unter `tests/e2e/` (390 px und Desktop, gemockte API, keine Produktivdaten). Das Docker-Image wird nur bei Releases gebaut und erst nach grünen Tests.
- Lokal vor jedem Commit: siehe [AGENTS.md](../AGENTS.md), Abschnitt 3.

## Sichtbarkeit und Teilen

- Teilen per Link (`src/shares.rs`): `POST /api/books/{id}/share` liefert den aktiven Link oder legt einen an (128 Bit, base64url). `DELETE` widerruft ihn. Die Seite `/s/{token}` ist ohne Anmeldung erreichbar und zeigt nur Buchdaten, Cover, optional den Download und den QR-Code. Widerrufene oder unbekannte Links liefern 404.
- Regale teilen (`src/shelf_shares.rs`): `GET /api/shelf-shares/auswahl` nennt, was sich teilen lässt, `GET /api/shelf-shares/vorschau?what=` zeigt es dem Besitzer, `POST /api/shelf-shares` liefert den bestehenden Link oder legt einen an, `DELETE /api/shelf-shares/{token}` beendet ihn. Gespeichert ist nur die Auswahl (`jahr/2026`, `regal/{id}`), der Inhalt wird bei jedem Aufruf aus Sicht des Besitzers gebaut. Öffentlich sind `/s/r/{token}`, `/daten`, `/cover/{buch}` (nur Bücher dieses Regals) und `/qr.svg`. Nach außen gehen Titel, Autoren, Seitenzahl, Bewertung und Cover. Mit `is_private` markierte Bücher fehlen. Wird ein Regal oder Tag gelöscht, löscht ein Trigger den Link. Eine umbenannte Reihe ist eine neue Auswahl.

Jedes Buch gehört dem Nutzer in `books.added_by`. Standard ist privat: Andere Nutzer sehen und öffnen es nicht (Antwort 404, damit die Existenz nicht verraten wird). Gibt der Besitzer es frei (`books.shared = 1`), können andere es ansehen, lesen und herunterladen. Ändern, löschen und zusammenführen darf nur der Besitzer; bei Büchern ohne Besitzer nur der Admin (403 bei sichtbaren fremden Büchern).

- Die Regeln stehen zentral in `src/visibility.rs`. Neue Abfragen auf `books` nutzen `visibility::own` (nur eigene Bücher, z. B. Statistik, Empfehlungen, Exporte) oder `visibility::accessible` (eigene und freigegebene, z. B. Detail, Download, Cover).
- Die Bibliotheksliste (`GET /api/books`) liefert ohne Parameter nur eigene Bücher. `scope=shared|all` und `owner=<id>` blenden freigegebene Bücher anderer ausdrücklich ein.
- Duplikaterkennung (ISBN, Titel/Autor, Datei-Prüfsumme) vergleicht nur mit eigenen Büchern. Dieselbe Datei darf bei verschiedenen Nutzern liegen.
- Empfehlungen aus dem Geschmack anderer Nutzer zählen nur Bewertungen für Bücher, die der Besitzer freigegeben hat.
- Der globale OPDS-Token (ohne Nutzer) sieht nur freigegebene Bücher; persönliche Tokens sehen die eigenen.

## Werke und Ausgaben (T16)

Ein Buch-Datensatz bleibt immer eine Ausgabe (Sprache, Format, Datei, ISBN). Ein Werk fasst Ausgaben desselben Werks zusammen, z. B. deutsche und englische Ausgabe.

- Datenmodell (`migrations/0038_works.sql`): `works` (pro Nutzer, optionaler Titel), `work_books` mit Primärschlüssel `(user_id, book_id)`, also höchstens eine Gruppe je Nutzer und Buch, und `work_rejections` für abgelehnte Vorschläge. Ein Trigger löst eine Gruppe mit weniger als zwei Ausgaben automatisch auf.
- Nur eigene Bücher (`books.added_by`) werden verbunden. Geteilte Bücher anderer können dadurch nie in fremden Gruppen auftauchen. Alle Lesepfade filtern zusätzlich auf eigene Bücher.
- Verbinden und Trennen ändern weder Datei, ISBN, Lesedurchgänge, Notizen, Zitate, Regale noch Tags. `GET/POST/DELETE /api/books/{id}/editions` (`src/works.rs`).
- Vorschläge "Gehört zum selben Werk?" nutzen denselben Schlüssel wie der Bestenlisten-Abgleich (`booklists::match_key` mit `canon_key`, also Titel, Autor und Alias-Tabelle). Sie werden nie automatisch verbunden. Ein Ablehnen wird in `work_rejections` gespeichert.
- Zusammenführen (`merge_books`) löscht ein Buch. Ausgaben verbinden lässt beide Bücher bestehen. Das behaltene Buch übernimmt die Gruppe, falls es noch keine hat. Dubletten, die bereits Ausgaben desselben Werks sind, meldet die Dublettenansicht nicht mehr.
- Übernehmen aus dem Lesekreis erzeugt ein neues eigenes Buch ohne Werkzuordnung. Es wird über den Vorschlag "Gehört zum selben Werk?" angeboten.
- Der Export (`src/transfer.rs`) arbeitet pro Ausgabe. CSV (`Work`) und JSON (`work_id`) enthalten die Werkkennung; der CSV-Import verbindet Zeilen mit gleicher Kennung wieder. Der BookBuddy-Export bleibt unverändert.
- Bücherübersicht: Die Option "Ausgaben zusammenfassen" (pro Nutzer im Browser, Standard aus) zeigt eine Karte je Werk. Filter und Suche wirken vorher. Der Zähler auf der Karte nennt alle eigenen Ausgaben des Werks. Auswahlmodus wählt weiterhin einzelne Bücher. Öffentliche Seiten sind nicht betroffen.

Zählregeln (durch Tests in `src/works.rs` abgesichert):

- Statistik, Jahresziele und Lesedurchgänge zählen je Buch wie bisher. Verbinden und Trennen ändern weder Status noch Lesedurchgänge.
- Bestenlisten: Ein Werk gilt als vorhanden, wenn eine seiner Ausgaben in der Bibliothek steht (`booklists::match_books`). Ein Wunschbuch derselben Gruppe zählt nur als Wunsch.

## Bewusste Entscheidungen

- **Keine Framework- oder Datenbankmigration:** React/Next.js oder eine externe Datenbank würden Speicherbedarf und Betriebsaufwand vervielfachen, ohne bei höchstens fünf Nutzern Mehrwert zu bringen. Messungen für größere Kataloge sind als T12 geplant, bevor optimiert wird.
