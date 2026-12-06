# Bibliothek

Leichtgewichtige, selbst gehostete E-Book-Bibliothek und Lesestatistik in **Rust (Axum)** und **SQLite (WAL-Modus)** für Docker-Umgebungen mit **Authelia ForwardAuth**.

Gestaltet im Bauhaus-/Swiss-Grid-Design mit lokal gehosteten Schriften (`Big Shoulders Display`, `Instrument Sans`, `Instrument Serif`) sowie Tag- und Nachtmodus.

## Screenshots

### Öffentliche Ansicht (`/`) & Buchvorschläge
Besucher sehen ohne Anmeldung aktuelle Lektüre, den physischen und digitalen Bestand, die Wunschliste sowie das Multi-User-Vorschlagsformular:

![Öffentliche Bibliothek ohne Anmeldung](docs/screenshots/public-storefront.png)

![Buchvorschlags-Formular mit Benutzerauswahl und Pflichtfeld Name](docs/screenshots/public-suggestions.png)

### Verwaltungs-Übersicht (`/app`, Tag- & Nachtmodus)
Eingeloggte Benutzer verwalten ihre Regale, physische und digitale Bücher, Bewertungen sowie eingehende Buchvorschläge mit 1-Klick-Übernahme:

![Bibliotheks-Übersicht im Tagmodus](docs/screenshots/app-overview.png)

![Bibliotheks-Übersicht im Nachtmodus](docs/screenshots/app-overview-dark.png)

### Lesestatistik & Jahresziele (`/app#/stats`)
Konfigurierbare Bücher- und Seitenziele, Tempo-Indikator, Monatsdiagramme sowie Genre- und Bewertungsauswertungen:

![Lesestatistik mit Jahresziel und Monatsdiagrammen](docs/screenshots/app-stats.png)

## Features

- **E-Book-Bibliothek (`.epub`, `.mobi`, `.azw3`):** Multi-File-Upload per Drag & Drop, Auswahldialog oder **BookDrop-Inbox** (`/data/inbox` mit optionalem Auto-Import, inspiriert von BookLore & Tome). Titel, Autoren, ISBN, Genres, Cover und geschätzte Seitenzahl werden direkt aus den Dateien gelesen. SHA-256-Deduplizierung verhindert doppelte Dateien.
- **Eingebauter EPUB-Browser-Reader:** Direktes Lesen im Browser (`#/read/{id}/{file_id}`) mit Kapitelnavigation, Schriftgrößenwahl, Tastenkürzeln (`←`/`→`) und automatischer Fortschrittsspeicherung.
- **OPDS 1.2 Katalog (`/opds`):** Direkte Anbindung für KOReader, Panels, Moon+ Reader & andere E-Reader-Apps (inspiriert von Stump, BookLore & Tome), abgesichert per `OPDS_TOKEN` oder Authelia.
- **Einträge auch ohne Datei & Library Check:** Physische Bücher oder Wunschlisten-Titel können per mobilem **ISBN-Kamera-Scanner**, **Google Books + Deutsche Nationalbibliothek (DNB) + OpenLibrary Suche** oder manuell angelegt werden. Suchergebnisse markieren automatisch bereits vorhandene Bücher (inspiriert von Shelfmark).
- **Übersicht im Regal- & Raster-Stil + Eigene Regale:** Horizontal scrollbare Cover-Reihen (*Wird gelesen* inkl. Netflix-Fortschrittsbalken, eigene Regale wie *Favoriten* / *Wunschliste*, *Zuletzt hinzugefügt*, *Bestbewertet*, *Ungelesen*, Top-Genres), Reihen-Verknüpfung auf der Detailseite sowie filterbares Raster.
- **Lesestatus, Bewertung, Fortschritt & Zeiträume:** Markieren als *Ungelesen*, *Wird gelesen* (mit aktueller Seite) oder *Gelesen*; Bewertung von **1,0 bis 5,0 Sternen in 0,5-Schritten**; frei anpassbare Daten für **Begonnen am** und **Beendet am** sowie persönliche Notizen.
- **Statistik-Tab & Jahres-Leseziele:** Konfigurierbare Bücher- und Seitenziele pro Jahr inkl. Tempo-Indikator (*voraus / hinter Schnitt*, inspiriert von Tome), Jahresfilter, *Abschlussmonat* vs. *Anteilig pro Lesetag*, Monatsdiagramme, Genre-Auswertung, Bewertungs-Histogramm, Top-Autoren und Rekorde.
- **BookBuddy+ & Goodreads Kompatibilität:** Bidirektionaler CSV-Import & -Export für **BookBuddy+** (DE & EN, inkl. Status, 0,5-Sterne, Start-/Enddatum, aktueller Seite, Serie/Band, Kategorien/Tags/Favoriten/Wunschliste als Regale & automatischem Cover-Download) sowie Goodreads-Import und JSON-Backup.
- **Anpassbare Cover:** Integrierte Cover-Websuche (Apple Books, Google Books, OpenLibrary via serverseitigem Proxy), eigener Bildupload oder direkte Bild-URL.
- **Öffentliche Ansicht (`/`) & Buchvorschläge:** Besucher sehen ohne Anmeldung, was aktive Benutzer aktuell lesen, welche **physischen & digitalen** Bücher im Bestand sind sowie die Wunschliste, und können direkt Buchvorschläge einreichen (Ziel-Benutzer aus allen aktiven Benutzern wählbar, Pflichtfeld eigener Name, Spam-Schutz per Honeypot & Rate-Limit). Im geschützten Bereich (`/app`) lassen sich Vorschläge mit 1 Klick auf die Wunschliste oder als physisches/digitales Buch übernehmen.
- **Standard-Wunschliste & Multi-User:** Jeder Authelia-Benutzer erhält automatisch eine geschützte Standard-**Wunschliste** (`Wunschliste`), getrennt verwaltete Besitzarten (*Physisch*, *Digital*, *Beides*), eigene Regale, Ziele, Bewertungen, Vorschlags-Postfächer und individuelle Sichtbarkeits-Einstellungen.
- **Authelia-kompatibel:** Liest `Remote-User`, `Remote-Name` und `Remote-Email` aus dem Reverse Proxy (Nginx Proxy Manager, Traefik, Caddy) auf `/app` und `/api/*`, während `/` öffentlich zugänglich bleibt.

## Architektur

- **Einzelnes Binary:** Statische Web-Assets inkl. WOFF2-Schriften sind via `rust-embed` eingebettet; SQLite-Migrationen laufen automatisch beim Start.
- **Persistenz:** Alle Daten liegen in einem einzigen Docker-Volume unter `/data`:
  - `/data/library.sqlite` (SQLite im WAL-Modus)
  - `/data/books/{book_id}/{file_id}.{ext}`
  - `/data/covers/{book_id}.jpg` & `{book_id}_thumb.jpg`
  - `/data/inbox/` (BookDrop-Ordner für automatischen Datei-Import)

## Schnellstart mit Docker

> Eine ausführliche Schritt-für-Schritt-Anleitung für **Docker, Portainer, Authelia, Reverse Proxy (Nginx/Traefik), Anna's Archive, OPDS, BookDrop und Backups** findest du in **[SETUP.md](SETUP.md)**.

```bash
cp .env.example .env
# Für lokalen Betrieb ohne Reverse Proxy: AUTH_MODE=none in .env belassen
docker compose up -d --build
```

Die Oberfläche ist anschließend unter `http://<host>:8085` erreichbar.

### Betrieb hinter Authelia

1. In `.env` oder `docker-compose.yml` setzen:
   - `AUTH_MODE=authelia`
   - optional `TRUSTED_PROXIES=172.18.0.0/16` (Netz des Reverse Proxys)
   - optional `OPDS_TOKEN=<geheimer-token>` für E-Reader-Apps unter `/opds`
2. Reverse Proxy mit Authelia ForwardAuth konfigurieren:
   - Beispiel für Nginx liegt in [deploy/nginx-authelia.conf](deploy/nginx-authelia.conf).
   - Beispiel-Labels für Traefik stehen als Kommentar in [docker-compose.yml](docker-compose.yml).
3. Für den mobilen ISBN-Kamera-Scanner ist HTTPS erforderlich (wird vom Reverse Proxy bereitgestellt). Der Container setzt automatisch `Permissions-Policy: camera=(self)`.

## Umgebungsvariablen

| Variable | Standard | Beschreibung |
| :--- | :--- | :--- |
| `BIND_ADDR` | `0.0.0.0:8080` | Bind-Adresse im Container |
| `DATA_DIR` | `/data` | Verzeichnis für SQLite, Bücher, Cover und Inbox |
| `DATABASE_URL` | `sqlite:///data/library.sqlite?mode=rwc` | SQLite-Verbindungs-URL |
| `AUTH_MODE` | `authelia` | `authelia` (Header-Auth) oder `none` (Single-User) |
| `DEFAULT_USER` | `local` | Benutzername bei `AUTH_MODE=none` |
| `AUTH_HEADER_USER` | `Remote-User` | Header für den Benutzernamen |
| `TRUSTED_PROXIES` | *(leer)* | Kommagetrennte Proxy-IPs/CIDRs, die Header setzen dürfen |
| `GOOGLE_BOOKS_API_KEY` | *(leer)* | Optionaler Google Books API Key für höhere Kontingente |
| `ANNAS_BASE_URL` | *(leer)* | Optionaler Anna's Archive Mirror (z. B. `https://annas-archive.org`) |
| `ANNAS_SECRET_KEY` | *(leer)* | Optionaler Anna's Archive Member Key für direkten Fast-Download |
| `OPDS_TOKEN` | *(leer)* | Optionaler Token für OPDS-Feed (`/opds?token=...` oder Basic Auth) |
| `INGEST_INTERVAL_SECS` | `0` (`30` in Compose) | BookDrop-Scan-Intervall für `/data/inbox` in Sekunden (`0` = nur manuell) |
| `MAX_UPLOAD_MB` | `500` | Maximales Upload-Limit pro Anfrage in MB |
