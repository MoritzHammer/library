# Einrichtungs- & Betriebsanleitung (Docker, Portainer & Authelia)

Diese Anleitung beschreibt Schritt für Schritt, wie du die **Bibliothek** auf deiner Docker-/Proxmox-/Portainer-Umgebung in Betrieb nimmst, mit **Authelia** absicherst und die optionalen Integrationen (Anna's Archive, Google Books, OPDS, BookDrop, mobiler ISBN-Scanner) einrichtest.

---

## 1. Voraussetzungen

- Docker Engine + Docker Compose (bzw. Portainer Stacks)
- Reverse Proxy mit HTTPS (z. B. **Nginx**, **Nginx Proxy Manager**, **Traefik** oder **Caddy**)
  - *Wichtig:* HTTPS ist nicht nur für Authelia nötig, sondern auch Voraussetzung für den mobilen **ISBN-Kamera-Scanner** im Browser (`getUserMedia` funktioniert aus Sicherheitsgründen nur über `https://` oder `localhost`).
- Bestehende **Authelia**-Instanz (für Single-Sign-On / ForwardAuth)

---

## 2. Lokaler Schnelltest (ohne Authelia)

Wenn du die App zuerst lokal oder intern im LAN ohne Reverse Proxy testen möchtest:

```bash
cp .env.example .env
```

Prüfe in `.env`:
```env
AUTH_MODE=none
DEFAULT_USER=moritz
```

Container bauen und starten:
```bash
docker compose up -d --build
```

Prüfen, ob der Server läuft:
```bash
curl http://localhost:8085/api/health
# Erwartet: {"status":"ok","version":"0.1.0"}
```

Die Oberfläche erreichst du im Browser unter `http://<server-ip>:8085`.

---

## 3. Produktivbetrieb mit Docker / Portainer & Authelia

### Schritt 3.1 – `.env` bzw. Portainer-Umgebungsvariablen konfigurieren

Lege folgende Variablen im Portainer-Stack (oder in `.env`) fest:

```env
TZ=Europe/Berlin
AUTH_MODE=authelia
AUTH_HEADER_USER=Remote-User
AUTH_HEADER_NAME=Remote-Name
AUTH_HEADER_EMAIL=Remote-Email

# Empfohlen: Nur dein Reverse-Proxy-Subnetz darf die Header senden!
# Prüfe das Subnetz mit: docker network inspect <proxy-netz>
TRUSTED_PROXIES=172.18.0.0/16

# Optional: Höheres Tageskontingent für Google Books API
GOOGLE_BOOKS_API_KEY=

# Optional: Anna's Archive Suche & direkter Fast-Download
ANNAS_BASE_URL=https://annas-archive.org
ANNAS_SECRET_KEY=

# Optional: Token für OPDS-E-Reader-Apps (KOReader, Panels, Moon+ Reader)
OPDS_TOKEN=dein-langes-zufalls-token

# Optional: Automatisches Einlesen aus /data/inbox alle 30 Sekunden (0 = aus)
INGEST_INTERVAL_SECS=30

MAX_UPLOAD_MB=500
```

### Schritt 3.2 – Container-Netzwerk & Ports absichern

Im Produktivbetrieb hinter Authelia sollte Port `8080` **nicht** direkt nach außen offen sein (sonst könnte jemand `Remote-User`-Header fälschen):

- **Variante A (Empfohlen, gemeinsames Proxy-Netz):** Entferne den `ports:`-Block in `docker-compose.yml` und hänge den Container an dein Reverse-Proxy-Netz (z. B. `proxy`), oder
- **Variante B (Host-Proxy wie Nginx auf dem Host):** Binde den Port nur an Localhost:
  ```yaml
  ports:
    - "127.0.0.1:8085:8080"
  ```

### Schritt 3.3 – Authelia-Regel (`configuration.yml`)

Ergänze in deiner Authelia-Konfiguration unter `access_control.rules` deine neue Subdomain (z. B. `books.moritzhammer.org`):

```yaml
access_control:
  rules:
    - domain: "books.moritzhammer.org"
      policy: two_factor   # oder one_factor
```

### Schritt 3.4 – Reverse Proxy einrichten

#### Option A: Nginx + Authelia ForwardAuth
Eine fertige Vorlage liegt in [deploy/nginx-authelia.conf](deploy/nginx-authelia.conf). Achte auf drei Punkte:
1. `client_max_body_size 500M;` setzen (für Multi-E-Book-Uploads).
2. Die Header `Remote-User`, `Remote-Name` und `Remote-Email` per `proxy_set_header` an den Container weiterreichen.
3. Optional einen eigenen `location /opds`-Block **ohne** Authelia-ForwardAuth eintragen, wenn du E-Reader-Apps per `OPDS_TOKEN` anbinden möchtest (der Container prüft dann das Token selbst).

#### Option B: Traefik + Authelia
Aktiviere die vorbereiteten `labels:` in [docker-compose.yml](docker-compose.yml) und passe Hostname sowie Middleware-Namen (`authelia@docker`) an deine Traefik-Konfiguration an.

---

## 4. Optionale APIs & Erweiterungen einrichten

### A. Anna's Archive (Suche & Fast-Download)
1. Trage unter `ANNAS_BASE_URL` eine aktuell erreichbare Anna's-Archive-Domain ein (z. B. `https://annas-archive.org` oder ein aktueller Mirror).
2. Für den **direkten Import in die Bibliothek** („Importieren“-Button):
   - Account auf Anna's Archive erstellen & Mitgliedschaft/Spende aktivieren (schaltet den offiziellen `/dyn/api/fast_download.json`-Endpunkt frei).
   - Deinen persönlichen **Secret Key** aus dem Account als `ANNAS_SECRET_KEY` in der Container-Umgebung hinterlegen.
3. Ohne Key (oder falls Anna's Archive eine Browser-Prüfung vorschaltet) zeigt die Oberfläche automatisch einen Direktlink zum Öffnen im eigenen Browser an.

### B. Google Books API Key (optional)
- Die verfeinerte Suche (`Titel`, `Autor`, `ISBN`, `Sprache`) sowie die **Deutsche Nationalbibliothek (DNB)** und **OpenLibrary** funktionieren **ohne API-Key**.
- Falls du bei vielen Suchen ans kostenlose Google-Rate-Limit stößt:
  1. In der Google Cloud Console die **Books API** aktivieren und einen API-Key erstellen.
  2. Den Key als `GOOGLE_BOOKS_API_KEY` eintragen.

### C. OPDS 1.2 für KOReader / Kobo / E-Reader-Apps
1. Setze `OPDS_TOKEN` auf ein langes Zufallspasswort (z. B. `openssl rand -hex 24`).
2. Trage in deiner E-Reader-App (z. B. KOReader -> *OPDS-Katalog hinzufügen*) folgende URL ein:
   - `https://books.moritzhammer.org/opds?token=<DEIN_OPDS_TOKEN>`
   - Alternativ `https://books.moritzhammer.org/opds` mit HTTP Basic Auth (Benutzername beliebig, Passwort = `<DEIN_OPDS_TOKEN>`).

### D. BookDrop / Inbox-Ordner (`/data/inbox`)
- Wenn du Bücher per Samba, SFTP, Syncthing oder einem anderen Container automatisch einwerfen willst, mounte ein Host-Verzeichnis auf `/data/inbox` (oder nutze das `library_data`-Volume):
  ```yaml
  volumes:
    - library_data:/data
    - /pfad/auf/server/bookdrop:/data/inbox
  ```
- Alle `.epub`-, `.mobi`- und `.azw3`-Dateien darin werden alle `INGEST_INTERVAL_SECS` Sekunden (Standard: `30`) automatisch verarbeitet, mit Metadaten & Cover versehen und nach `/data/books` verschoben. Duplikate landen in `/data/inbox/duplicates/`.

### E. Weitere integrierte APIs (Hardcover, KOReader Sync, Gutenberg, Wikipedia, Bookcover)
- **Hardcover.app GraphQL API (optional):** Erstelle in deinen Hardcover-Kontoeinstellungen ein API-Token und setze `HARDCOVER_API_KEY`. Hardcover liefert dann automatisch zusätzliche Metadaten, genaue Seitenzahlen und scharfe Cover in der Suche.
- **KOReader Progress Sync (`/koreader`):** Setze `KOREADER_SYNC_KEY` (oder nutze `OPDS_TOKEN`). Trage in KOReader unter *Progress Sync -> Custom sync server* die URL `https://books.moritzhammer.org/koreader`, deinen Benutzernamen (wie in Authelia) und den Key als Passwort ein. Dein Lesefortschritt vom E-Reader aktualisiert automatisch Status & `Aktuelle Seite` in der Bibliothek.
- **Schlüssellos & sofort aktiv:** **Gutendex / Project Gutenberg** (70.000+ legale Gratis-EPUBs mit 1-Klick-Import), **Wikipedia REST API** (Klick auf einen Autorennamen öffnet Porträt & Kurzbio), **Bookcover API** (Goodreads-Cover in der Cover-Suche) sowie **DNB (Deutsche Nationalbibliothek)** benötigen keinerlei Konfiguration.

---

## 5. Erster Start & Workflows in der Oberfläche

1. **Bücher hochladen:** Ziehe eine oder mehrere `.epub`/`.mobi`-Dateien direkt ins Browserfenster oder klicke auf **+ Buch / Upload**.
2. **Physische Bücher per Handy scannen:** Öffne die Seite über HTTPS auf dem Smartphone -> **ISBN scannen** -> Barcode auf der Buchrückseite vor die Kamera halten -> mit einem Klick anlegen (auch ohne E-Book-Datei).
3. **BookBuddy+ & Goodreads Bestand mitnehmen:** Exportiere in **BookBuddy+** unter *Einstellungen -> Exportieren -> CSV* (alle Felder einschließen) und lade die Datei in der Bibliothek unter **Tools / OPDS** hoch. Titel, Autoren, ISBN, Seitenzahlen, Serie/Band, Lesestatus, 0,5-Sterne, Start-/Enddatum, aktuelle Seite, Notizen, Kategorien/Tags/Favoriten/Wunschliste (als Regale) und fehlende Cover werden automatisch übernommen. Über **Für BookBuddy+ (CSV)** kannst du deinen Bestand jederzeit auch wieder zurück nach BookBuddy+ exportieren. Goodreads-CSVs werden ebenfalls automatisch erkannt.
4. **Lesestatus, Bewertung & Cover pflegen:** Klicke auf ein Buchcover -> Status (*Ungelesen / Wird gelesen / Gelesen*), 0,5-Sterne-Bewertung (1,0–5,0), *Begonnen am*, *Beendet am*, *Aktuelle Seite* sowie eigene Regale pflegen. Über **Cover ändern** kannst du per Web-Suche (Apple Books, Google Books, OpenLibrary), Bild-Upload oder Bild-URL ein anderes Cover setzen.
5. **Im Browser lesen:** Bei jedem EPUB erscheint in der Dateien-Box der Button **Lesen** (speichert dein aktuelles Kapitel und den Fortschritt automatisch).
6. **Statistik & Jahresziel:** Im Tab **Statistik** über **Ziel bearbeiten** dein Bücher- und Seitenziel setzen sowie zwischen *Abschlussmonat* und *Anteilig / Tag* umschalten.

---

## 6. Backup, Restore & Updates

### Backup (ein einziges Volume)
Alle Daten (SQLite-Datenbank, E-Book-Dateien und Cover) liegen unter `/data`. Für ein konsistentes SQLite-Backup im laufenden Betrieb:

```bash
# Sicherer SQLite-Online-Snapshot + Archiv des gesamten /data-Ordners
docker run --rm -v library_data:/data -v "$(pwd)":/backup alpine \
  tar czf "/backup/library-backup-$(date +%F).tar.gz" -C /data .
```

*(Alternativ über **Tools / OPDS** jederzeit einen CSV- oder JSON-Export deiner Metadaten & Lesehistorie herunterladen.)*

### Update auf eine neue Version
```bash
git pull
docker compose up -d --build
```
Datenbank-Migrationen laufen beim Container-Start automatisch.

---

## 7. Checkliste vor dem Go-Live

- [ ] `.env` bzw. Portainer-Variablen gesetzt (`AUTH_MODE=authelia`, `TRUSTED_PROXIES`, optional `OPDS_TOKEN` & `ANNAS_SECRET_KEY`)
- [ ] Container nicht ungeschützt auf `0.0.0.0:8085` im Internet exponiert
- [ ] Reverse Proxy mit HTTPS + `client_max_body_size 500M` + Authelia ForwardAuth aktiv
- [ ] `/api/health` meldet `{"status":"ok"}`
- [ ] Test-Login über Authelia -> Benutzername erscheint oben rechts in der Navigationsleiste
- [ ] Automatisches Backup für das Volume `library_data` im Proxmox-/Docker-Backupplan aufgenommen
