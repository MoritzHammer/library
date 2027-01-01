# Bibliothek

Leichtgewichtige, selbst gehostete E-Book-Bibliothek, E-Reader-Auslieferung und Lesestatistik in **Rust (Axum)** und **SQLite (WAL-Modus)** für Docker-Umgebungen mit **Authelia ForwardAuth** (optimiert für <= 5 Nutzer bei minimalem CPU- und RAM-Bedarf).

Gestaltet im Bauhaus-/Swiss-Grid-Design mit lokal gehosteten Schriften (`Big Shoulders Display`, `Instrument Sans`, `Instrument Serif`), Tag-, Nacht- und Bunt-Modus und mobiloptimierter Bedienung. Gestaltungsregeln: [DESIGN.md](DESIGN.md), offene Aufgaben: [TODO.md](TODO.md).

## Screenshots

> Alle Screenshots zeigen eine Demo-Bibliothek mit gemeinfreien Klassikern. Die Cover sind die eingebauten Platzhalter (Stil „Bauhaus“ bzw. „Poster“), keine Verlags-Cover.

### Bücher (`/app`, Tag- & Nachtmodus)
Regale im Netflix-Stil, Seitenleiste mit globaler Suche, Regalauswahl, Aktionen und Konto:

![Bücher-Ansicht im Tagmodus mit Seitenleiste](docs/screenshots/app-overview.png)

![Bücher-Ansicht im Nachtmodus mit Platzhalter-Stil Poster](docs/screenshots/app-overview-dark.png)

### Übersicht (`/app#/dashboard`)
Lesesträhne, Tagesfortschritt, Jahresziel, Lieblingszitat und aktuelle Bücher auf einen Blick:

![Übersicht mit Kennzahlen und Lieblingszitat](docs/screenshots/app-dashboard.png)

### Entdecken & Bestenlisten (`/app#/discover`)
Regelbasierte Empfehlungen und acht Bestenlisten (DW, ZEIT, NYT, Guardian, Modern Library, TIME, The Greatest Books, BBC) mit Abgleich gegen die eigene Bibliothek. Jeder Eintrag öffnet eine Detailseite mit Beschreibung, weiteren Listen und „Auf die Wunschliste“:

![Bestenlisten mit Import, Wunschliste und Hinweis In Bibliothek](docs/screenshots/app-discover-booklists.png)

![Detailseite eines Bestenlisten-Eintrags](docs/screenshots/app-booklist-entry.png)

### Lesestatistik (`/app#/stats`)
Lesetage, Lesesträhne, Ziele, Leseprofil, ungelesene Bücher und Monatsdiagramme:

![Lesestatistik mit Heatmap und Jahreszielen](docs/screenshots/app-stats.png)

### Buchdetails & Teilen
Detailseite mit Teilen-Link und QR-Code; die geteilte Seite funktioniert ohne Anmeldung:

![Buchdetailseite](docs/screenshots/app-book-detail.png)

![Geteilte Buchseite mit QR-Code](docs/screenshots/public-share.png)

### Cover & Formate (Generelle Einstellungen)
Format-Badges in sieben Stilen, Karten-Overlays, zehn Platzhalter-Stile, Schatten und Buchrücken, mit Live-Vorschau:

![Einstellungen für Cover, Format-Badges und Platzhalter](docs/screenshots/app-cover-settings.png)

### Öffentliche Ansicht (`/` und `/u/<name>`)
Startseite mit Auswahl der freigegebenen Bibliotheken sowie Profile mit Bestand, Wunschliste und Buchvorschlägen:

![Öffentliche Startseite](docs/screenshots/public-storefront.png)

![Öffentliches Profil](docs/screenshots/public-profile.png)

### Mobil & PWA
Bottom-Navigation, Seitenleiste als Menü-Drawer, 44px-Tap-Ziele und Liquid-Glass-Bedienelemente:

<p>
  <img src="docs/screenshots/mobile-overview.png" alt="Mobile Bücher-Ansicht" width="300" />
  <img src="docs/screenshots/mobile-menu.png" alt="Mobiles Menü mit Regalen, Aktionen und Konto" width="300" />
</p>

## Features

### Bibliothek & Lesen
- **E-Books und physische Bücher (`.epub`, `.mobi`, `.azw3`):** Multi-File-Upload, Drag & Drop, **BookDrop-Inbox** (`/data/inbox`), SHA-256-Deduplizierung, Dubletten-Merge (automatisch erkannt oder zwei Bücher selbst gewählt), ISBN-Kamera-Scanner und eingebauter EPUB-Reader (`#/read/{id}/{file_id}`).
- **Papierkorb:** Gelöschte und zusammengeführte Bücher lassen sich 30 Tage lang samt Dateien, Zitaten und Lesedaten wiederherstellen.
- **Aufräumen:** Autoren, Genres und Reihen umbenennen oder zusammenlegen, Angaben für viele Bücher auf einmal setzen, Dateien in ein anderes Buch verschieben, Speicher-Übersicht mit fehlenden Dateien.
- **Regale & Ansichten:** Eigene und intelligente Regale, „Als Nächstes“ nach Lesepriorität, Wunschliste, Serien-Erkennung (Wikidata/OpenLibrary), Zufallsauswahl und Aufräum-Filter.
- **Schnellbewertung per Longpress** (am Desktop Rechtsklick): Status, Besitzart, Regale und Bewertung ohne die Detailseite zu öffnen.
- **Zitate (`#/quotes`):** Kategorien, 1-10-Bewertung, Kindle `My Clippings.txt` und KOReader-Highlights (inkl. Plugin); das Lieblingszitat erscheint in der Übersicht.
- **Ausleihen, Fälligkeiten (ICS), Wiederlesen und Lesesessions.**

### Navigation & Darstellung
- **Seitenleiste** (ein-/ausblendbar, links oder rechts): globale Suche über Bücher, Regale, Seiten und Einstellungen (`/`, Strg/Cmd+K), Regale oder normale Ansicht mit Regalauswahl, Aktionen und Konto mit Tag/Nacht/Bunt. Mobil wird sie zum Menü-Drawer.
- **Einstellungen als eigene Seiten:** Profileinstellungen und Generelle Einstellungen; Admin-Bereiche (Ablage, Nacht-Jobs) sehen nur Admins.
- **Cover & Formate:** Farbcodierte Format-Badges (EPUB, PDF, CBZ, MOBI, Audio) in sieben Stilen, Karten-Overlays und Platzhalter-Cover in zehn Stilen (Bauhaus, Konstruktivistisch, Memphis, Leinen, Poster, Aurora, Vista, Marmoriert, Taschenbuch, Typografisch). Echte Cover werden nie überschrieben.
- **Bauhaus-/Swiss-Grid-Design** mit Tag-, Nacht- und Bunt-Modus, einstellbarem Hintergrund-Farbverlauf und lokal gehosteten Schriften.

### Statistik & Entdecken
- **Übersicht (`#/dashboard`):** „Heute gelesen“-Eintrag, Lesesträhne, Jahresziel, aktuelle Bücher und Lieblingszitat.
- **Statistik (`#/stats`):** Vergangenheitskompatible Heatmap, Lesesträhne, Ziele für Bücher, Seiten, Autoren, Genres und Kontinente, Leseprofil, Restzeit für ungelesene Bücher und Tier-Liste pro Jahr. „Top 10 wählen“ hält je Jahr deine zehn besten Bücher fest, die Liste lässt sich als Bild teilen (`#/top`).
- **Tagebuch (`#/tagebuch`):** Verlauf der gelesenen Bücher nach Monaten, als Liste oder Cover, nach Jahr und Bewertung gefiltert. Erneut gelesene Bücher stehen je Durchgang darin. Am Handy unter „Mehr“.
- **Entdecken (`#/discover`):** Regelbasierte Empfehlungen ohne KI, ein **Überraschungsbuch** (NPR Books We Love, Five Books, Buchpreise über Wikidata), eine **Linksammlung** mit Empfehlungsseiten, interaktives Buchuniversum und **Bestenlisten** mit Import, Wunschliste, Hinweis „In Bibliothek“ und Detailseite pro Eintrag.
- **Metadaten:** DNB, Google Books, OpenLibrary, Hardcover und Wikidata (Auszeichnungen, Verfilmungen, Originaltitel), Community-Score und automatisches Cover-Nachladen.

### Teilen & Mehrbenutzer
- **Strikte Nutzer-Isolation:** Jeder sieht nur seine Bücher; Freigaben sind Opt-in.
- **Kreis:** Internes Teilen mit Folgen, Anfragen und Feed; eigene Beiträge lassen sich löschen.
- **Öffentliche Ansicht:** Startseite mit Auswahl der Bibliotheken, freigegebene Profile, Wunschliste mit anonymer Reservierung und Buchvorschläge.
- **One-Click-Share:** Teilen-Link (`/s/<token>`) mit Buchdetails, Download (falls Datei vorhanden) und QR-Code, jederzeit widerrufbar.
- **Regale teilen (`#/teilen`):** Lesejahr, Top 10, eigenes Regal, Tag, Reihe, Genre, Autor oder alle gelesenen Bücher als öffentliche Seite (`/s/r/<token>`) voller Buchrücken: Breite nach Seiten, Punkte für Sterne, Lesezeichen bei fünf Sternen, jedes Buch anklickbar. Immer aktuell, auf Wunsch mit Ablauf, jederzeit widerrufbar. Dasselbe Regal gibt es als Poster zum Drucken: PDF oder Bild, DIN A4 bis A1, Rahmengrößen oder eigene Maße, dazu als Bild für Storys (9:16) und als Zeitraffer-Video. Das Regal lässt sich sortieren, ein Lesejahr bringt einen Rückblick mit, Besucher können Bücher empfehlen. Auf dem **Wunschregal** reservieren Freunde ein Geschenk, und du siehst nur, wie viele Wünsche vergeben sind. Ein **zweites Regal** (aus Movies oder von einem Freund) erscheint auf Wunsch mit auf der Seite, gemischt oder im Vergleich. Zum **Einbetten** in eine eigene Webseite gibt es unter „Einbetten“ den fertigen Code. Als privat markierte Bücher fehlen dort, Notizen sind nie enthalten.
- **Zitate teilen:** Öffentlicher Link (`/s/q/<token>`) mit Zitat und eigener Seite zum Buch, ohne Notiz und ohne Download, jederzeit widerrufbar.
- **Optionale Datei-Ablage & Anfragen:** Standardmäßig aus; nur per PIN (`PUBLIC_DROPS_PIN`) oder ausdrücklicher Freigabe, strikt getrennt von der Bibliothek.

### E-Reader & Apps
- **OPDS 1.2 und KOSync:** Persönliche OPDS-URLs (`/opds/u/<token>`), KOReader-Fortschrittssync mit Multi-Device-Historie und automatischer Session-Erkennung, EPUB->MOBI-Ablage für Kindle.
- **Import & Export:** BookBuddy+ und Goodreads (CSV, DE & EN), JSON-Export, SQLite-Backups im Nachtlauf.
- **Hörbuch:** Liest EPUBs auf Deutsch oder Englisch vor. Das Handy erzeugt das Audio selbst und speichert es zum Hören ohne Netz; der Server lädt nur einmalig die Stimme (je Sprache rund 95 MB) von jsDelivr und Hugging Face nach `DATA_DIR/speech`.
- **PWA:** Offline-Service-Worker, installierbar, mobile Bottom-Navigation.
- **iOS-App (sideloadbar, ohne Entwicklerlizenz):** WebView um die Web-App, Build über GitHub Actions. Siehe [docs/IOS.md](docs/IOS.md).

## Demo

`AUTH_MODE=demo` startet eine öffentliche Demo: jeder Besucher bekommt ein eigenes, kurzlebiges Konto mit Beispielbüchern, alles mit Außenwirkung ist gesperrt. Betrieb: `docker-compose.demo.yml`, SETUP.md Abschnitt 8.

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

> Eine ausführliche Anleitung für **Docker, Portainer, Authelia, Reverse Proxy (Nginx/Traefik), OPDS, BookDrop, Backups und optionale Integrationen** findest du in **[SETUP.md](SETUP.md)**.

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
| `DATA_DIR` | `/data` | Verzeichnis für SQLite, Bücher, Cover, Ablage und Inbox |
| `DATABASE_URL` | `sqlite:///data/library.sqlite?mode=rwc` | SQLite-Verbindungs-URL |
| `AUTH_MODE` | `authelia` | `authelia` (Header-Auth) oder `none` (Single-User) |
| `DEFAULT_USER` | `local` | Benutzername bei `AUTH_MODE=none` |
| `AUTH_HEADER_USER` | `Remote-User` | Header für den Benutzernamen |
| `TRUSTED_PROXIES` | *(leer)* | Kommagetrennte Proxy-IPs/CIDRs, die Header setzen dürfen |
| `GOOGLE_BOOKS_API_KEY` | *(leer)* | Optionaler Google Books API Key |
| `HARDCOVER_API_KEY` | *(leer)* | Optionaler Hardcover.app API Token |
| `PUBLIC_DROPS_PIN` | *(leer)* | PIN-Schutz für öffentliche Ablage & Anfragen auf `/` (ohne PIN oder Freigabe deaktiviert) |
| `PUBLIC_DROPS_ALLOW_UNAUTHENTICATED` | `false` | Nur auf `true` setzen, wenn öffentliche Ablage ohne PIN ausdrücklich gewünscht ist |
| `OPDS_TOKEN` | *(leer)* | Optionaler globaler Fallback-Token für `/opds` (persönliche Tokens automatisch pro User) |
| `KOREADER_SYNC_KEY` | *(leer)* | Optionaler globaler Fallback-Key für `/koreader` |
| `INGEST_INTERVAL_SECS` | `0` (`30` in Compose) | BookDrop-Scan-Intervall für `/data/inbox` in Sekunden |
| `MAX_UPLOAD_MB` | `500` | Maximales Upload-Limit pro Anfrage in MB |
