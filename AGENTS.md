# AGENTS.md: Einstiegspunkt für KI-Coding-Agenten

Dieses Repository enthält **Bibliothek**, eine leichtgewichtige, selbst gehostete E-Book-Bibliothek, E-Reader-Auslieferung und Lesestatistik.

## 1. Rahmenbedingungen & Leitplanken

- **Zielprofil:** Maximal `<= 5` Nutzer auf ressourcenarmer Hardware (geringe CPU & RAM).
- **Stack:** Ein einzelnes **Rust/Axum**-Binary + **SQLite (WAL-Modus)** + eingebettetes **Vanilla-JS (ES-Module) & CSS** via `rust-embed`. **Kein Node-Buildstep, kein Webpack/Vite, kein Redis/Postgres, kein lokales ML/LLM.**
- **Sprache & Stil:**
  - Alle UI-Texte und Nutzermeldungen auf **Deutsch** (kompakt, mobilfreundlich, wenig Beschreibungstext).
  - **Keine Gedankenstriche (`—`, Em-Dash)** in Code, UI-Texten oder Kommentaren.
  - Bauhaus-/Swiss-Grid-Designsystem mit Tag- und Nachtmodus aus dem **Bauhaus-Kit** (`web/kit/`, `kit/`, Regeln in `kit/RULES.md`). `kit/` und `web/kit/` sind Kopien: nie hier ändern, sondern im Repository Bauhaus-Kit, danach mit `node <Bauhaus-Kit>/tools/sync.mjs <Bibliothek>` neu einspielen. Eigene Styles der Bibliothek liegen in `web/css/`, Dateien bleiben unter 600 Zeilen.
- **HTML in Skripten:** Nur ``render(el, html`…`)`` aus `/kit/js/dom.js`, nie `innerHTML`. ``html`…` `` maskiert jeden Wert selbst, `esc()` gibt es nicht mehr. Auch Teilstücke mit Attributen oder Tags brauchen ``html`…` ``. Listen direkt einsetzen (ohne `.join('')`), mit Trenner über `joinHtml`. Eine leere Liste ist wahr, deshalb `liste.length` prüfen. Berechnete Werte über `data-vars="--value:${pct}%"` statt `style`.
- **Sicherheit & Isolation:**
  - App unter `/app` und `/api/*` läuft hinter **Authelia ForwardAuth** (`AUTH_MODE=authelia`, Header `Remote-User`).
  - Öffentliche Seiten (`/`, `/u/{username}`, `/api/public/*`), OPDS (`/opds/*`) und KOSync (`/koreader/*`) umgehen Authelia und authentifizieren sich über eigene Tokens.
  - **Öffentliche E-Book-Ablage & Anfragen (`public_drops.rs`, `/data/public_drops/`)** sind strikt isoliert und dürfen **niemals** in die Hauptbibliothek schreiben oder daraus lesen. Nur der konfigurierte Admin (`ADMIN_USER`, Standard: `moritz`) verwaltet Anfragen und Datei-Uploads.
- **Schreibtransaktionen:** Immer `util::begin_write(&db)` statt `db.begin()`. Eine Transaktion, die erst liest und dann schreibt, scheitert sonst bei gleichzeitigen Zugriffen sofort mit HTTP 500. Solange sie offen ist, nicht über den Pool schreiben.
- **Lesestand ändern:** `PUT /api/books/{id}/reading` führt zusammen: Fehlende Felder bleiben erhalten, `base` enthält die zuletzt geladenen Werte. Formulare schicken `base: readingBase(...)` mit. Seiten nur über `activity::book_page_change` oder `activity::device_pages` verbuchen.
- **Nutzerdateien:** Eine Quelle wird erst gelöscht, wenn die Kopie nachweislich vollständig ist.

## 2. Projektstruktur

```text
src/
├── main.rs                 # Server-Start, Router, Tracing/Docker-Logs, Hintergrund-Inbox-Watcher, Befehl `verify-restore`
├── config.rs               # ENV-Konfiguration (DATA_DIR, AUTH_MODE, ADMIN_USER, MAX_UPLOAD_MB, ...)
├── state.rs                # AppState (SqlitePool, reqwest::Client, Cover-Semaphore)
├── assets.rs               # rust-embed für web/ (WICHTIG: nach web/-Änderungen `touch src/assets.rs`!)
├── auth.rs                 # Authelia-Header-Auth & Single-User-Modus
├── books/                  # Bücher, Reading States, Besitzart, Duplikaterkennung & Merge (mod.rs re-exportiert; model, list, matching, duplicates, write, metadata, ownership, reading, sessions, undo, progress, merge; tests/ & bench_tests.rs)
├── shelves.rs              # Regale (Wunschliste, Kindle, Favoriten, Als Nächstes) & Jahresziele
├── ingest.rs               # E-Book-Import (Transaktion + Aufräumen bei Teilfehlern), Integritätscheck, ZIP-Extraktion, Inbox-Scanner
├── file_writeback.rs       # EPUB-Rückschreiben der Metadaten (T83) & EPUB-Reparatur (T84): Original-Sicherung, atomares Ersetzen, Absturz-Abgleich
├── jobs/                   # Nacht-Job-Queue, Scheduler (Nachholen, Wiederholungen), EPUB->MOBI-Ablage, SQLite VACUUM-Backups & TTL-Bereinigung (settings, backups, drops, queue, run, scheduler, handlers, tests)
├── backup_verify.rs        # Restore-Prüfung (integrity_check, Prüfsummen, fehlende Medien)
├── test_support.rs         # Gemeinsame isolierte Testumgebung (nur cfg(test))
├── trash/                  # Papierkorb: Zeilen am Buch als JSON-Snapshot (Tabellen aus den Fremdschlüsseln), Dateien in DATA_DIR/trash, Wiederherstellen auch nach Zusammenführen, 30 Tage (Migration 0050). Bücher nie direkt löschen, immer trash::delete_book
├── manage/                 # Werkzeuge: Namen aufräumen (names), Mehrfach-Angaben (fields), Buch aufteilen (split), Speicher (storage)
├── transfer.rs             # BookBuddy+/Goodreads CSV- & JSON-Import/Export
├── opds.rs                 # OPDS 1.2 Katalog (/opds, /opds/u/{token})
├── koreader.rs             # KOSync Progress Server, Multi-Device-Historie & Lesesessions
├── koreader_plugin.rs       # KOReader-Plugin aus deploy/koreader: ZIP und signiertes Update (/koreader/plugin). Bei Änderungen am Plugin die Version in _meta.lua erhöhen
├── public_drops.rs         # Öffentliche Buchanfragen, Admin-E-Book-Ablage (.mobi-Warnung, optionaler PIN) & ZIP-Download
├── activity.rs             # Leselogs, vergangenheitskompatible Heatmap & Streaks
├── stats.rs                # Multi-Ziele, Kontinente (Wikidata), Backlog & Reading DNA
├── quick.rs                # Schnellzugriff (Scriptable): eigener qck_-Schlüssel, Seiten heute, Buch schnell anlegen (Migration 0046)
├── goal_books.rs           # Leseliste zum Jahresziel: konkrete Bücher je Jahr, erledigt bei Abschluss im Zieljahr (Migration 0045)
├── discover.rs             # Deterministische Empfehlungen (ohne ML) & Buchuniversum-Graph
├── surprise.rs             # Überraschungsbuch: zieht ein Buch aus NPR, Five Books oder Buchpreisen (Wikidata), nur auf Knopfdruck
├── quotes/                 # Kindle My Clippings.txt Parser & Zitate (model, list, reader_highlights, clippings, koreader_highlights, koreader_lua, review, tests)
├── public/                 # Öffentliche Bibliothek, Wunschlisten-Reservierungen & Buchvorschläge (catalog, detail, meta, cover, search, suggestions, settings, wishlist, ratelimit, tests/)
├── covers.rs               # Cover-Speicher, Proxy & Hintergrund-Nachladen
├── booklists.rs            # Bestenlisten (src/booklists/*.json), Abgleich mit der Bibliothek, Regale der öffentlichen Startseite
├── shares.rs               # One-Click-Share: Teilen-Links /s/{token} mit Download und QR-Code; Zitate unter /s/q/{token}, Buchseite dazu ohne Download
├── shelf_shares.rs         # Regale öffentlich teilen (/s/r/{token}, Seite #/teilen): `what` nennt die Auswahl, z. B. jahr/2026, Inhalt entsteht bei jedem Aufruf neu, private Bücher fehlen immer (Migrationen 0054, 0055). HTML, CSP und Prüfung des zweiten Regals kommen aus kit/rust/src/share_page.rs
├── shelf_gifts.rs          # Wunschregal: Geschenke reservieren (/s/r/{token}/geschenke), gleiche Tabelle wie die öffentliche Wunschliste; der Besitzer erfährt nur die Anzahl
├── cover_tones.rs          # Farbe je Cover für geteilte Regale, einmal berechnet (kit/rust/src/tone.rs)
├── qr.rs                   # Eigener QR-Encoder (Byte-Modus, ECC M, Versionen 1-10) als SVG
├── circle/                 # Kreis: internes Teilen, Folgen, Anfragen, Feed, Gemeinsam lesen (settings, members, catalog, clone, requests, feed, group_reads, tests/)
├── onboarding.rs           # Einrichtung & Funktions-Tour: Fortschritt pro Nutzer (`/api/me/onboarding`)
├── tags.rs                 # Tags: farbige Schlagwörter pro Nutzer, Zuordnung zu Büchern
├── widgets.rs              # Übersicht-Layout pro Nutzer (`/api/me/widgets`), Widget-Schlüssel, `/api/widget` (JSON) und `/widget/{art}` (iframe-HTML)
├── diary.rs                # Tagebuch: beendete Lesedurchgänge aus reading_states und reading_sessions, ohne eigene Tabelle
├── top_ten.rs              # Top 10 des Jahres: selbst gewählt aus dem, was in dem Jahr beendet wurde, auch frühere Lesedurchgänge (Migration 0053)
├── reading_timer.rs        # Lese-Timer: ein laufender Timer je Nutzer (`/api/me/timer`), Stoppen schreibt einen Leselog (Migration 0039)
├── works.rs                # Werke (T16): Ausgaben desselben Werks verbinden, Vorschläge, Zählung für Bestenlisten (Migration 0038)
├── reader.rs               # Eingebauter Browser-EPUB-Reader; reader/position.rs: Textlänge je Kapitel und Seitenliste der Druckausgabe
├── speech.rs               # Dateien der Vorlesefunktion: holt Stimme und Laufzeit einmal (feste Adressen, Prüfsummen) nach DATA_DIR/speech und liefert sie aus. Gesprochen wird im Browser, nie am Server
├── fulltext/               # Volltextsuche in EPUBs: eigene search.db (store), Abgleich & Indexierung (index), Suche mit Sichtbarkeit (search), Ausschnitte (snippet), FTS-Abfrage (query), Handler (api), Tests
├── ebook/                  # EPUB- & MOBI/AZW3-Parser + eingebauter Pure-Rust EPUB->MOBI6-Konverter (convert.rs), EPUB-Schreibkern (epub_write.rs) & Reparatur (epub_repair.rs)
├── providers/              # Google Books, DNB, OpenLibrary, Hardcover, Wikidata (Serien/Enrichment)
└── api/                    # HTTP-Handler (mod.rs, books.rs, extra.rs, search.rs)

web/
├── index.html              # App-Shell (Auth-App + Public-View + Mobile-Bottom-Nav + Modal-Host)
├── sw.js                   # Service Worker (Version setzt der Server ein, neue Dateien in `SHELL_URLS` eintragen)
├── kit/                    # Kopie des Bauhaus-Kits: Tokens, Komponenten, Shell, Bunt, Hintergründe, Seitenleiste, Reader, Schriften (nicht ändern)
├── css/                    # Eigene Styles: app (Grundlagen), books, panels, tools, responsive, dashboard, insights, requests, reader, circle, bunt, navigation, covers, spines, touch, utilities; share.css nur für geteilte Seiten
└── js/
    ├── app.js              # Haupt-Router, Bücher-Ansicht, Upload und Start
    ├── app-state.js        # Zustand der App, Regal-Regeln und Filter
    ├── overview-html.js    # Bücherseite als HTML: Karten, Regale, Reihen, Raster
    ├── book-store.js       # Bücherbestand im Zustand aktualisieren, ohne neu zu laden
    ├── app-setup.js        # Einmalige Einrichtung beim Start
    ├── library-modals.js, series-modals.js # Dialoge der Bücherseite. Funktionen aus app.js kommen als Parameter, nie über einen Import von app.js
    ├── api.js              # HTTP-Client + Browser-ZIP-Streaming
    ├── zip.js              # Zero-Dependency Lazy ZIP/Zip64-Entpacker im Browser
    ├── modals.js           # Öffentliche Ablage/Anfragen, Nacht-Jobs/Backups, Duplikate & Überrasch-mich
    ├── dashboard.js        # Übersicht (#/dashboard) als Widget-Fläche: Raster, Anpassen-Modus, Layout speichern
    ├── widgets.js          # Widget-Registry der Übersicht (IDs, Größen, Render-Funktionen, Standardanordnung)
    ├── day-log.js          # Dialog „Leseeinträge“: Einträge eines Tages ansehen, korrigieren, ergänzen, löschen
    ├── widget-embed.js     # Einstellungsblock "Widgets einbinden" (Schlüssel, Vorschau, iframe- und Homepage-Code)
    ├── quick-access.js     # Einstellungsblock "Schnellzugriff (Scriptable)": qck_-Schlüssel, Skript mit Schlüssel kopieren
    ├── sidebar.js          # Seitenleiste nur am Desktop: Darstellung, Suche, Ansicht und Regalauswahl, Aktionen, Konto
    ├── more.js             # Handy-Seite „Mehr“ (#/mehr): Zeilenliste mit Statistik, Zitaten, Lesekreis, Verwaltung, Darstellung, Abmelden; Abzeichen auf dem Tab
    ├── search-page.js      # Handy-Seite „Suche“ (#/suche): großes Suchfeld, gruppierte Treffer, Regale und Tags als Schnellwahl
    ├── global-search.js    # Clientseitige Suche über Bücher, Regale, Seiten und Einstellungen
    ├── settings-pages.js   # Einstellungen: Liste (#/settings) und Unterseiten konto, darstellung, bibliothek, geraete, hilfe, verwaltung; alte Adressen leiten weiter
    ├── tool-block.js       # Einklappbarer Einstellungsblock, lädt den Inhalt erst beim Öffnen
    ├── book-picker.js      # Buchsuche mit Auswahl für merge-tool.js und split-tool.js
    ├── split-tool.js       # Einstellungsblock "Buch aufteilen"
    ├── names-tool.js       # Einstellungsblock "Autoren, Genres und Reihen aufräumen"
    ├── trash-tool.js       # Einstellungsblock "Papierkorb" und Meldung mit "Rückgängig" nach dem Löschen
    ├── storage-tool.js     # Einstellungsblock "Speicher"
    ├── bulk-fields.js      # Dialog "Angaben" der Mehrfachbearbeitung
    ├── merge-tool.js       # Einstellungsblock "Bücher zusammenführen": zwei eigene Bücher suchen, wählen und verbinden
    ├── user-menu.js        # Name im Header, Tag/Nacht/Bunt-Umschalter
    ├── ui-prefs.js         # Hintergrund und Seitenleisten-Einstellungen (localStorage)
    ├── ui-boot.js          # Setzt Hintergrund, Seitenbreite und Seitenleiste vor dem ersten Paint (CSP verbietet Inline-Skripte)
    ├── html.js             # joinHtml und fragment als Ergänzung zu html`…` und render() aus dem Kit
    ├── theme.js            # Tag/Nacht/Bunt: Kit-Umschalter plus Favicon und Abgleich mit dem Server
    ├── cover-*.js          # Cover-Einstellungen, Format-Badges, Platzhalter-Stile
    ├── booklists.js        # Bestenlisten in Entdecken und Regale der öffentlichen Startseite
    ├── discover.js         # Empfehlungen, Überraschungsbuch, einklappbare Bereiche & interaktives SVG-Buchuniversum
    ├── link-collection.js  # Linksammlung in Entdecken (Quellen der Bestenlisten und Empfehlungsseiten)
    ├── stats.js            # Heatmap, Jahresrückblick, Multi-Ziele, Kontinente & Reading DNA
    ├── public.js           # Öffentliche Ansicht, Buchanfragen, PIN-Ablage, ZIP-Download, Reservierungen & Vorschläge
    ├── quotes.js           # Zitate-Ansicht & Clippings-Import
    ├── quote-review.js     # Zitate wiederholen: Widget und Dialog (Spaced Repetition, Tageslimit 5)
    ├── reader.js           # Browser-EPUB-Reader
    ├── reader-position.js  # Reader: Buchseite in Textstelle umrechnen und zurück, Stelle im Kapitelrahmen setzen und verfolgen
    ├── reader-text.js      # Textansicht zum Markieren (T82): Absätze per DOM, Auswahl-Leiste, Markierungsliste
    ├── audiobook.js        # Hörbuch-Seite (#/hoeren/Buch/Datei): Player, Herunterladen, Löschen; Liste beim Start ohne Netz
    ├── audiobook-player.js # Ein Player für die ganze App: Kapitel oder Stücke nacheinander, Sperrbildschirm-Tasten, Hörposition
    ├── audiobook-maker.js  # Auftrag zum Erzeugen: Stück für Stück, nach Unterbrechung ab dem ersten fehlenden
    ├── audiobook-engine.js # Lädt die Stimme in den Cache bibliothek-speech-v1 und bedient den Worker
    ├── audiobook-worker.js # Klassischer Worker: Text -> Laute -> Ton (Piper über ONNX Runtime) -> MP3
    ├── audiobook-text.js   # Kapitel-HTML in Sätze und Stücke von rund einer Minute teilen (immer gleich)
    ├── audiobook-store.js  # Audio je Nutzer in IndexedDB; übersteht Updates und abgelaufene Anmeldungen
    ├── fulltext-search.js  # Ergebnisseite der Volltextsuche (#/textsuche?q=) mit Ausschnitten und Hervorhebung
    ├── fulltext-admin.js   # Admin-Block "Textsuche in Büchern" (Schalter, Status, Index neu aufbauen)
    ├── progress-sync.js    # Reader-Fortschritt: explizites Speichern, Offline-Warteschlange, Konflikte
    ├── goals.js            # Jahresziel-Fortschritt (Dashboard + Statistik)
    ├── goal-list.js        # Leseliste zum Jahresziel (Statistik): Jahr wählen, Bücher suchen, hinzufügen, entfernen
    ├── dates.js            # Einheitliches Datumsformat TT/MM/JJJJ
    ├── onboarding.js       # Einrichtungs-Assistent (Später lokal, Nicht mehr anzeigen am Server), Hinweis auf der Übersicht (dynamisch geladen)
    ├── tour.js             # Funktions-Tour mit Hervorhebung am echten Element (dynamisch geladen)
    ├── tags.js             # Tag-Verwaltung und Tag-Filter
    ├── nav-memory.js       # Merkt Zurück-Ziele der Einstellungs- und Detailseiten
    ├── shortcuts.js        # Globale Tastenbefehle (g + Buchstabe, ?) und Tastenübersicht
    ├── diary.js            # Tagebuch (#/tagebuch): Verlauf nach Monaten, Liste oder Cover, Filter in der Adresse
    ├── top-ten.js          # Top 10 des Jahres (#/top?jahr=): Plätze, Auswahl, Dialog zum Ordnen
    ├── shelf-sharing.js    # Regale teilen (#/teilen): bindet die Seite aus dem Kit (shares.js, shelf.js) an /api/shelf-shares
    ├── top-ten-share.js    # Top 10 als Bild zum Teilen (1080 x 1920, dynamisch geladen)
    ├── stats-export.js     # PNG-Export der Statistik (exportiert auch die Zeichenhelfer)
    ├── year-review.js      # Jahresrückblick als Bilderserie (1080 x 1350, dynamisch geladen)
    ├── reading-time.js     # Lesezeit pro Buch: Formatierung der Server-Werte (T86)
    ├── reading-timer.js    # Lese-Timer: Leiste, Stoppdialog, Start-Knopf (Buchseite, Reader) und Widget-Inhalt
    ├── works.js            # Weitere Ausgaben (Detailseite), Vorschläge und Zusammenfassen in der Bücherübersicht (T16)
    ├── group-reads.js      # Gemeinsam lesen im Lesekreis: Runden, Fortschritt, Kommentare mit Spoilerschutz (Liste, Detail, Dialoge)
    ├── brand.js            # Logo (Inline-SVG) & Favicon-Wechsel
    ├── book-detail.js      # Buchseite: lädt das Buch, setzt Kopf, Umschalter (?teil=) und die vier Teile zusammen
    ├── book-state.js       # Buchseite: Teile, Adresse, Formatnamen und Zustand im Bücher-Cache
    ├── book-hero.js        # Buchseite: Kopf mit Cover, Titel, Lesestand und Hauptaktion
    ├── book-overview.js    # Buchseite, Teil Überblick: Beschreibung, Fakten, Reihe, Ausgaben, Regale, Tags, Score
    ├── book-reading.js     # Buchseite, Teil Lesen: Status, Seite, Bewertung, Timer, Leseplan, Durchgänge, Notizen
    ├── book-quotes.js      # Buchseite, Teil Zitate: Liste und Formular zum Hinzufügen
    ├── book-manage.js      # Buchseite, Teil Verwaltung: Besitzart, Teilen, Dateien, Cover, Serie, Löschen
    ├── book-sync.js        # Buchseite: Sync-Diagnose und KOReader-Geräte (lädt beim Öffnen)
    ├── book-modals.js      # Buchseite: Teilen/QR, Cover ändern, Metadaten bearbeiten und abgleichen
    └── scanner.js          # Kamera-ISBN-Scanner (inkl. Serien-Scan)

migrations/                 # Sequenzielle SQLite-Migrationen (nur ergänzen, nie ändern)
ios/                        # iOS-WebView-App (XcodeGen), Build per .github/workflows/ios.yml (pausiert)
docs/screenshots/           # README-Screenshots (Demo-Daten, Platzhalter-Cover)
tests/e2e/                  # Playwright-Smoke-Tests mit isolierten Fixtures und gemockter API
scripts/check-js.sh         # JS-Syntaxcheck je Datei (Module als ESM)
design/icons/               # Icon-Quellen, nicht ausgeliefert
docs/ARCHITECTURE.md        # Ausführliche Architektur- & Performance-Dokumentation
SETUP.md                    # Docker-, Portainer-, NPM- & Authelia-Setup
```

> **Sichtbarkeit:** Jede neue Abfrage auf `books` muss `visibility::own` oder `visibility::accessible` verwenden (siehe `docs/ARCHITECTURE.md`, Abschnitt „Sichtbarkeit und Teilen“). Handler mit Buch-ID prüfen mit `ensure_accessible` (lesen) bzw. `ensure_owner` (ändern).

## 3. Entwicklungs- & Verifikations-Workflow

### Arbeitsweise

- **Fehler beheben:** Zuerst mit einem Test nachstellen, der deswegen fehlschlägt. Erst dann ändern, bis er besteht. Der Test bleibt. Lässt sich der Fehler nicht im Test nachstellen, das mit Grund dazuschreiben.
- **Ursache vor Korrektur:** Erst belegen, woher der Fehler kommt (Meldung, Log, kleinster Fall), dann dort ändern, nicht am Symptom. Hilft eine Korrektur nicht, sie zurücknehmen, statt die nächste daraufzusetzen.
- **Fertig heißt geprüft:** „Fertig“ oder „behoben“ nur, wenn die Prüfungen unten seit der letzten Änderung gelaufen sind. Was nicht geprüft wurde, ausdrücklich nennen.

### Ablauf

1. **Nach Änderungen unter `web/`:**
   - Neue `.js`- und `.css`-Dateien in `web/sw.js` unter `SHELL_URLS` eintragen. Die Version der Dateien setzt der Server ein. `DATA_CACHE` und `COVER_CACHE` nur hochzählen, wenn sich ihr Inhalt ändert, sonst verschwinden offline gespeicherte Bücher.
   - Adressen von `.js` und `.css` ausgeschrieben in Anführungszeichen, nicht zusammengesetzt: Der Server hängt dort die Version an.
   - `touch src/assets.rs` ausführen, damit `rust-embed` geänderte Web-Dateien sicher neu einbettet.
2. **Pflicht-Checks vor jedem Commit:**
   ```bash
   (rg -n "—" web/ src/ || echo "ZERO_EM_DASHES")
   node kit/check.mjs               # Kit-Regeln; Altlasten stehen in kit.baseline.json, neue Verstöße blockieren
   ./scripts/check-js.sh            # prüft jede JS-Datei einzeln
   (cd tests/e2e && npm install && npx playwright install chromium && npm test)
   touch src/assets.rs
   cargo test
   cargo build
   ```
3. **Datenbank-Migrationen:** Neue Tabellen/Spalten immer als neue nummerierte Datei in `migrations/00XX_name.sql` anlegen (SQLx führt sie beim Start automatisch aus).
4. **Echtes Binary testen:** `cd tests/e2e && npm run test:real` startet das Rust-Binary mit temporärem `DATA_DIR` und `AUTH_MODE=none` auf Port `REAL_PORT` (Standard 4190) und führt alle `*-real.spec.mjs` aus. `npm run test:start` misst nur die Startzeit und läuft auch in der CI. Ohne `REAL_BIN=/pfad/zum/binary` wird `cargo run` verwendet. In `npm test` (ohne gebautes Binary) wird dieser Test übersprungen.
5. **Abhängigkeiten:** Keine neuen Cargo-Crates oder npm-Pakete hinzufügen, solange bestehende Mittel (Axum, SQLx, Reqwest, Scraper, Zip, Vanilla JS) ausreichen.
