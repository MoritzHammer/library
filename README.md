# Bibliothek

Leichtgewichtige, selbst gehostete E-Book-Bibliothek, E-Reader-Auslieferung und Lesestatistik in **Rust (Axum)** und **SQLite (WAL-Modus)** für Docker-Umgebungen mit **Authelia ForwardAuth** (optimiert für <= 5 Nutzer bei minimalem CPU- und RAM-Bedarf).

Gestaltet im Bauhaus-/Swiss-Grid-Design mit lokal gehosteten Schriften (`Big Shoulders Display`, `Instrument Sans`, `Instrument Serif`), Tag-/Nachtmodus und mobiloptimierter Icon-Bedienung.

## Screenshots

### Öffentliche Ansicht (`/`) & Buchvorschläge
Besucher sehen ohne Anmeldung aktuelle Lektüre, freigegebene Bücher (inkl. schreibgeschützter Buchübersicht), die Wunschliste sowie das Multi-User-Vorschlagsformular:

![Öffentliche Bibliothek ohne Anmeldung](docs/screenshots/public-storefront.png)

![Buchvorschlags-Formular mit Benutzerauswahl und Pflichtfeld Name](docs/screenshots/public-suggestions.png)

### Verwaltungs-Übersicht (`/app`, Tag- & Nachtmodus)
Eingeloggte Benutzer verwalten Regale, physische und digitale Bücher, Bewertungen, E-Reader-Profile und Buchvorschläge:

![Bibliotheks-Übersicht im Tagmodus](docs/screenshots/app-overview.png)

![Bibliotheks-Übersicht im Nachtmodus](docs/screenshots/app-overview-dark.png)

### Lesestatistik & Jahresziele (`/app#/stats`)
GitHub-Heatmap, Reading Streaks, Multi-Ziele (Bücher, Seiten, Autoren, Genres, Kontinente), Reading DNA, Backlog-Kennzahlen und Monatsdiagramme:

![Lesestatistik mit Jahresziel und Monatsdiagrammen](docs/screenshots/app-stats.png)

## Features

- **Minimalistisches Heute-Dashboard (`#/dashboard`):** BookOrbit-inspiriertes Dashboard mit `+ Heute gelesen`-Quick-Action, Direkt-Fortschritt für aktive Bücher, Streak-/Ziel-KPIs und automatischem Regal **„Als Nächstes“** (alle ungelesenen Bücher mit Lesepriorität).
- **E-Book-Bibliothek (`.epub`, `.mobi`, `.azw3`):** Multi-File-Upload (fehlertolerant pro Datei), Drag & Drop, **BookDrop-Inbox** (`/data/inbox` mit optionalem Auto-Import), SHA-256-Deduplizierung, eingebauter EPUB-Browser-Reader (`#/read/{id}/{file_id}`), ISBN-Kamera-Scanner, Serien-Erkennung per Wikidata/OpenLibrary inkl. manueller Buchauswahl sowie **🎲 Überrasch mich**-Zufallsauswahl und Aufräum-Filter (*Ungelesen > 1 Jahr*, *Wunschliste > 6 Monate*, *Angefangen > 90 Tage*).
- **Öffentliche E-Book-Anfragen & Admin-Ablage:** Besucher können auf der öffentlichen Startseite (`/`, ohne gewählten Nutzer) unkompliziert mehrere Bücher gleichzeitig anfragen und vom Admin (`ADMIN_USER`, Standard: `moritz`) bereitgestellte Dateien einzeln oder gesammelt als **ZIP** herunterladen. Unter **Tools** legt der Admin Dateien per Drag & Drop oder Ordnerauswahl isoliert ab (inkl. `.mobi`-Hinweis & Warnung bei anderen Formaten), ohne dass die Hauptbibliothek verändert wird.
- **User-basiertes OPDS 1.2 & KOSync mit Multi-Device-Historie:** Persönliche OPDS-URLs (`/opds/u/<token>`) und user-basierter KOReader-Fortschrittssync (`/koreader`) inkl. append-only Sync-Historie, automatischer Lesesession-Erkennung (`<= 45 Min.`), Geräte-Meilensteinen und Anzeige des zuletzt aktiven Geräts.
- **GitHub-Heatmap, Streaks, Multi-Ziele, Reading DNA & Backlog (`#/stats`):** Vergangenheitskompatible 12-Monats- bzw. Jahres-Heatmap (aus KOSync, historischen Lesezeiträumen & analogem Nachtragen), aktuelle/längste Serie, Ziele für **Bücher, Seiten, Autoren, Genres & Kontinente** (on-demand Wikidata-Cache), **Leseprofil (Reading DNA)** und **Backlog-Kennzahlen** (ungelesene Seiten & Restzeit in Jahren).
- **Community Book-Score & Wikidata-Enrichment:** On-demand gecachter Book-Score (OpenLibrary & Google Books) für Bücher und eingehende Vorschläge sowie Wikidata-Fakten (**Auszeichnungen**, **Verfilmungen** mit Jahr & Regie, **Originaltitel**, **Originalsprache**, **Autoren-Pseudonyme**).
- **Deterministische Empfehlungen & Buchuniversum (`#/discover`):** Regelbasierte Empfehlungen ohne KI/ML (Lieblingsautoren, Top-Genres, Reihen, Auszeichnungen, Mood-Filter, Empfehlungen aus freigegebenen Büchern & OpenLibrary-Entdeckungen) plus interaktive **Buchuniversum-Karte** (SVG-Galaxie nach Genre-Clustern).
- **Lieblingszitate (`#/quotes`):** Eigener Tab für Zitate inkl. Kindle `My Clippings.txt`-Import. (Der frühere RSS-/BookTok-Feeds-Bereich wurde entfernt; alte `#/feeds`-Links führen zu Entdecken.)
- **BookBuddy+ & Goodreads Kompatibilität:** Bidirektionaler CSV-Import & -Export (DE & EN), JSON-Export (Katalogdaten, kein Gesamtbackup; siehe SETUP.md Abschnitt 6) und automatischer Cover-Nachlader (DNB/VLB, Goodreads, Apple Books, OpenLibrary).
- **Strikte Nutzer-Isolation:** Jeder Nutzer (`Remote-User`) sieht standardmäßig nur seine eigenen Bücher. Bücher anderer Nutzer erscheinen erst, wenn der Besitzer sie ausdrücklich freigibt, und nur über den Filter „Geteilt“ bzw. „Alle“ (mit Besitzerfilter und Kennzeichnung).
- **Öffentliche Ansicht (`/`) & Multi-User:** Getrennte Sichtbarkeits-Schalter für öffentliche Bibliothek und Wunschliste (inkl. anonymer Geschenk-Reservierung), schreibgeschützte Buchübersicht und Besucher-Buchvorschläge mit 1-Klick-Übernahme.
- **Mobile-First PWA:** Offline-Service-Worker, Bottom-Navigation, 44px-Icon-Buttons auf Mobilgeräten und kompakte UI-Texte.

## Architektur

Eine detaillierte Bewertung von Architektur, Modulstruktur, Datenmodell und Skalierungsgrenzen steht in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

- **Einzelnes Binary:** Statische Web-Assets inkl. WOFF2-Schriften sind via `rust-embed` eingebettet; alle SQLite-Migrationen unter `migrations/` laufen automatisch beim Start.
- **Persistenz:** Alle Daten liegen in einem einzigen Docker-Volume unter `/data`:
  - `/data/library.sqlite` (SQLite im WAL-Modus)
  - `/data/books/{book_id}/{file_id}.{ext}`
  - `/data/covers/{book_id}.jpg` & `{book_id}_thumb.jpg`
  - `/data/public_drops/` (öffentliche Ablage)
  - `/data/backups/` (Datenbank-Snapshots des Nachtlaufs)
  - `/data/quarantine/` (verwaiste Importdateien aus dem Integritätscheck)
  - `/data/inbox/` (BookDrop-Ordner)

## Schnellstart mit Docker

> Eine ausführliche Anleitung für **Docker, Portainer, Authelia, Reverse Proxy (Nginx/Traefik), Anna's Archive, OPDS, BookDrop und Backups** findest du in **[SETUP.md](SETUP.md)**.

```bash
cp .env.example .env
# Für lokalen Betrieb ohne Reverse Proxy: AUTH_MODE=none in .env belassen
docker compose up -d --build
```

Die Oberfläche ist anschließend unter `http://<host>:8085` erreichbar.

## Umgebungsvariablen

| Variable | Standard | Beschreibung |
| :--- | :--- | :--- |
| `BIND_ADDR` | `0.0.0.0:8080` | Bind-Adresse im Container |
| `DATA_DIR` | `/data` | Verzeichnis für SQLite, Bücher, Cover, Deliveries und Inbox |
| `DATABASE_URL` | `sqlite:///data/library.sqlite?mode=rwc` | SQLite-Verbindungs-URL |
| `AUTH_MODE` | `authelia` | `authelia` (Header-Auth) oder `none` (Single-User) |
| `DEFAULT_USER` | `local` | Benutzername bei `AUTH_MODE=none` |
| `AUTH_HEADER_USER` | `Remote-User` | Header für den Benutzernamen |
| `TRUSTED_PROXIES` | *(leer)* | Kommagetrennte Proxy-IPs/CIDRs, die Header setzen dürfen |
| `GOOGLE_BOOKS_API_KEY` | *(leer)* | Optionaler Google Books API Key |
| `HARDCOVER_API_KEY` | *(leer)* | Optionaler Hardcover.app API Token |
| `ANNAS_BASE_URL` | *(leer)* | Optionaler Anna's Archive Mirror |
| `ANNAS_SECRET_KEY` | *(leer)* | Optionaler Anna's Archive Member Key für Fast-Download |
| `OPDS_TOKEN` | *(leer)* | Optionaler globaler Fallback-Token für `/opds` (persönliche Tokens automatisch pro User) |
| `KOREADER_SYNC_KEY` | *(leer)* | Optionaler globaler Fallback-Key für `/koreader` |
| `INGEST_INTERVAL_SECS` | `0` (`30` in Compose) | BookDrop-Scan-Intervall für `/data/inbox` in Sekunden |
| `MAX_UPLOAD_MB` | `500` | Maximales Upload-Limit pro Anfrage in MB |
