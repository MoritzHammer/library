# Einrichtungs- & Betriebsanleitung

Diese Anleitung beschreibt das Self-Hosting von **Bibliothek** mit Docker Compose / Portainer, Nginx Proxy Manager (NPM) und Authelia ForwardAuth.

| Komponente | Beispiel / Empfehlung |
| --- | --- |
| **Docker-Host** | `<DOCKER_HOST_IP>` (z. B. `192.0.2.10`) |
| **Container-Management** | **Portainer** oder `docker compose` (Stack-Name: `library`) |
| **Host-Port** | **`0.0.0.0:8085`** (`${LIBRARY_BIND_ADDR:-0.0.0.0}:${LIBRARY_PORT:-8085}:8080`, Container-intern `BIND_ADDR=0.0.0.0:8080`; empfohlen: dediziertes Proxy-Netz ohne `ports:` oder `LIBRARY_BIND_ADDR=127.0.0.1`) |
| **Reverse Proxy** | **Nginx Proxy Manager** (oder Traefik / Caddy) |
| **SSO / 2FA** | **Authelia** (ForwardAuth) |
| **Domain / DNS** | **`library.example.com`** (z. B. via Cloudflare oder eigenem DNS) |

---

## 1. DNS anlegen

Lege bei deinem DNS-Anbieter (z. B. Cloudflare) einen `A`- oder `CNAME`-Record für `library.example.com` auf deinen Server bzw. deine dynamische DNS-Domain an.

> **Hinweis zu Cloudflare Free:** Cloudflare begrenzt einzelne HTTP-Requests im Proxy-Modus auf **100 MB**. Für einzelne E-Books oder im Browser entpackte ZIPs reicht das problemlos. Sehr große Uploads über 100 MB funktionieren direkt über LAN/VPN oder über den BookDrop-Ordner (`/data/inbox`).

---

## 2. Docker / Portainer Stack `library` ausrollen

1. Öffne **Portainer** -> **Stacks** -> **+ Add stack** (oder nutze `docker compose up -d`).
2. **Name:** `library`
3. **Build method:** **Repository**
   - **Repository URL:** `https://github.com/MoritzHammer/library`
   - **Repository reference:** `refs/heads/main`
   - **Compose path:** `docker-compose.yml`
4. Unter **Environment variables**:

```env
LIBRARY_BIND_ADDR=0.0.0.0
LIBRARY_PORT=8085
BIND_ADDR=0.0.0.0:8080
LIBRARY_MEM_LIMIT=512m
AUTH_MODE=authelia
DEFAULT_USER=local
ADMIN_USER=moritz
TRUSTED_PROXIES=127.0.0.1/32
OPDS_TOKEN=<erzeuge-mit-openssl-rand-hex-24>
KOREADER_SYNC_KEY=
PUBLIC_DROPS_PIN=
PUBLIC_DROPS_ALLOW_UNAUTHENTICATED=false
GOOGLE_BOOKS_API_KEY=
HARDCOVER_API_KEY=
INGEST_INTERVAL_SECS=30
MAX_UPLOAD_MB=500
```

> **Wichtig zu `TRUSTED_PROXIES`, Bind-Adresse und Proxy-Netz:**
> - `AUTH_MODE=authelia` verlangt zwingend mindestens eine gültige IP oder ein CIDR-Netz in `TRUSTED_PROXIES` (ohne gültige Einträge bricht der Start ab; Anfragen von nicht gelisteten IPs werden mit `403` abgewiesen).
> - `docker-compose.yml` und `.env.example` binden standardmäßig **`0.0.0.0:8085`** (`LIBRARY_BIND_ADDR=0.0.0.0`, Container-intern `BIND_ADDR=0.0.0.0:8080`), damit externe Reverse Proxys und Portainer-Stacks den Container direkt erreichen können. `TRUSTED_PROXIES` steht als Fail-Closed-Standard zunächst nur auf `127.0.0.1/32`.
> - **Standardempfehlung A (Dediziertes Docker-Proxy-Netz):** Reverse Proxy (NPM, Traefik, Caddy) und `library` in ein gemeinsames, dediziertes Docker-Proxy-Netz hängen (z. B. `proxy`), in `docker-compose.yml` den Block `ports:` entfernen (im Proxy dann `library:8080` als Ziel angeben) und in `TRUSTED_PROXIES` ausschließlich die konkrete `/32`-IP des Proxys in diesem Netz eintragen (z. B. `172.20.0.2/32`, ermittelbar per `docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' <proxy-container>`).
> - **Standardempfehlung B (Host-Port `0.0.0.0:8085` / externer Proxy):** Greift ein Reverse Proxy über den Host-Port `8085` zu, in `TRUSTED_PROXIES` ausschließlich die konkrete `/32`-IP des Proxys eintragen (z. B. `127.0.0.1/32,192.0.2.20/32`). Läuft der Proxy auf demselben Host, zusätzlich `LIBRARY_BIND_ADDR=127.0.0.1` setzen; läuft er auf einem anderen Host, Port `8085` per Host-Firewall (`ufw`/`iptables`) ausschließlich für diese Proxy-IP freigeben.
> - **Warnung vor breiten CIDR-Bereichen:** Niemals pauschale Bereiche wie `0.0.0.0/0`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` oder ganze LAN-/Bridge-Subnetze in `TRUSTED_PROXIES` freigeben. Jeder Container oder Host innerhalb dieser Bereiche könnte sonst `Remote-User`-Header fälschen und sich ohne Authelia-Anmeldung (auch als `ADMIN_USER`) anmelden.
> - **Tipp zum lokalen Test:** Zum kurzen Testen ohne Authelia kann temporär `AUTH_MODE=none` gesetzt werden. Im Produktivbetrieb unbedingt `AUTH_MODE=authelia` verwenden.

5. Klicke auf **Deploy the stack**. [docker-compose.yml](docker-compose.yml) zieht das vorgebaute Image **`ghcr.io/moritzhammer/library`** in der dort eingetragenen festen Version (überschreibbar mit `LIBRARY_VERSION`), sodass Updates in wenigen Sekunden ohne Build-CPU eingespielt werden.
6. Funktion prüfen:
   ```bash
   curl http://127.0.0.1:8085/api/health
   # (Falls `ports:` im dedizierten Proxy-Netz entfernt wurde: `docker compose exec library curl -fsS http://127.0.0.1:8080/api/health`)
   # Erwartet: {"status":"ok","version":"0.1.0"}
   ```

---

## 3. Authelia-Regel ergänzen

Ergänze in deiner Authelia-`configuration.yml` unter `access_control.rules`:

```yaml
access_control:
  rules:
    - domain: "library.example.com"
      policy: two_factor
```

Anschließend Authelia neu starten.

---

## 4. Nginx Proxy Manager einrichten

1. Neuen Proxy Host anlegen:
   - **Domain Names:** `library.example.com`
   - **Scheme:** `http`
   - **Forward Hostname / IP:** `library` *(Standardempfehlung im gemeinsamen dedizierten Docker-Proxy-Netz; sonst `<DOCKER_HOST_IP>`)*
   - **Forward Port:** `8080` *(im dedizierten Proxy-Netz; sonst `8085` bei Bindung an `0.0.0.0:8085` bzw. `127.0.0.1:8085`, und die `/32`-IP des Proxys in `TRUSTED_PROXIES` ergänzen)*
   - **Block Common Exploits:** Aktiv
   - **Websockets Support:** Aktiv
2. Tab **SSL**:
   - Let's Encrypt oder Wildcard-Zertifikat für `*.example.com` wählen.
   - **Force SSL** und **HTTP/2 Support** aktivieren. *(HTTPS ist Voraussetzung für den Kamera-ISBN-Scanner im Browser.)*
3. Tab **Advanced** -> **Custom Nginx Configuration**:
   - Inhalt aus [deploy/nginx-authelia.conf](deploy/nginx-authelia.conf) übernehmen und `authelia:9091` sowie `https://auth.example.com` an dein Setup anpassen.
   - *Wichtig:*
     - **`/`**, **`/u/<benutzername>`**, **`/s/<token>`** (Teilen-Links für Bücher, Zitate und Regale) und **`/api/public/*`** bleiben bewusst ohne Authelia erreichbar (öffentliche Profile, Wunschlisten, Buchvorschläge, öffentliche Buchanfragen & bereitgestellte Downloads, geteilte Buchseiten).
     - **`/app`** und alle privaten **`/api/*`**-Endpunkte sind durch **Authelia ForwardAuth** geschützt.
     - **`/opds`** und **`/koreader`** umgehen Authelia, authentifizieren sich über persönliche Sync-Tokens bzw. `OPDS_TOKEN` / `KOREADER_SYNC_KEY` und akzeptieren **keine** `Remote-User`-Header.
     - **`/api/widget`** (JSON) und **`/widget/*`** (HTML für iframes) umgehen Authelia, authentifizieren sich ausschließlich über den eigenen Widget-Schlüssel und sind nur lesend. Die Ausnahme ist bewusst genauso eng gefasst wie bei `/s/`.

---

## 5. BookBuddy+, OPDS, KOReader & BookDrop

### A. BookBuddy+ & Goodreads Migration
1. **Import:** CSV unter **Tools -> CSV-Import** hochladen. Optional lässt sich festlegen, dass alle Bücher ohne ein bestimmtes Tag/Regal (Standard: `Kindle`) als **physisch** markiert werden und/oder nur vorhandene Bücher aktualisiert werden.
2. **Export:** Unter **Tools -> Export & Backup** als BookBuddy+ CSV, Standard-CSV oder JSON herunterladen.

### B. OPDS 1.2 & KOReader Progress Sync
- **OPDS-Katalog:** Persönliche URL aus **Tools -> OPDS** (`/opds/u/<sync-token>`) im E-Reader eintragen.
- **KOReader Progress Sync:** Unter *Progress Sync -> Custom sync server* `https://library.example.com/koreader`, Benutzernamen und persönlichen Sync-Key (aus **Tools**) eintragen.

### Widgets einbinden
Lesewerte lassen sich auf anderen Seiten anzeigen, etwa auf einer Homepage. Das geht über den eigenen **Widget-Schlüssel**, den du unter **Profil -> Widgets einbinden** erzeugst. Er ist nicht der Sync-Token, kann nur lesen und lässt sich jederzeit mit **Widerrufen** abschalten. Den Klartext siehst du nur direkt nach dem Erzeugen; gespeichert wird nur ein Hash.

- **iframe:** `<iframe src="https://library.example.com/widget/ziel?theme=tag&key=SCHLÜSSEL" width="100%" height="180" style="border:0"></iframe>`. Verfügbare Arten: `lesen`, `ziel`, `straehne`, `heatmap`, `cover`, `zitat`. Farbschema per `theme`: `tag`, `nacht`, `auto` oder `transparent`.
- **Homepage (`customapi`):** `url: https://library.example.com/api/widget` mit dem Header `Authorization: Bearer SCHLÜSSEL`. Die Felder heißen z. B. `aktuell.titel`, `jahresziel.prozent`, `lesestraehne.aktuell`, `ungelesen`.
- Ohne oder mit falschem Schlüssel antwortet der Server mit 401 ohne weitere Angaben. Nach zu vielen Fehlversuchen aus einer IP kommt 429.
- **Einbettung:** `/widget/*` darf standardmäßig nur von der eigenen Domain eingebettet werden (`frame-ancestors 'self'`). Für eine Homepage auf einer anderen Domain setzt du im Container `WIDGET_FRAME_ANCESTORS="'self' https://home.example.org"`. Erlaubt sind `'self'`, `'none'` sowie Origins im Format `https://host[:port]`, ohne Platzhalter. Ungültige Werte verhindern den Start. Alle anderen Seiten behalten ihre Einstellung.
- **Logs:** Der Schlüssel steht im Query-String des iframe-Codes. Der Server protokolliert nur den Pfad, Reverse-Proxy-Zugriffslogs können aber den vollständigen Pfad mit `?key=` enthalten. Diese Logs ggf. kürzen.

### Schnellzugriff fürs iPhone (Scriptable)
Ein Scriptable-Widget mit zwei Knöpfen: **+15 Seiten** trägt für heute 15 Seiten ein, ohne Buch, und **Schnell hinzufügen** legt ein Buch per Titel oder ISBN an (gedruckt, E-Book oder Wunschliste). Ein kleines Widget öffnet beim Tippen ein Menü mit beiden Aktionen.

1. Unter **Profil -> Geräte -> Schnellzugriff (Scriptable)** einen Schlüssel erzeugen und **Skript mit Schlüssel kopieren** wählen.
2. In [Scriptable](https://scriptable.app) ein neues Skript anlegen, einfügen und einmal starten. Der Schlüssel wandert dabei in den iOS-Schlüsselbund.
3. Ein mittleres Scriptable-Widget auf den Home-Bildschirm legen und das Skript auswählen.

- Der **Schnellzugriff-Schlüssel** (`qck_…`) ist vom Widget-Schlüssel getrennt. Er kann nur `GET /api/quick` (Widget-Werte plus heute gelesene Seiten), `POST /api/quick/seiten` und `POST /api/quick/buch` und wird nur im Header `Authorization: Bearer` angenommen, nie im Query-String.
- Diese drei Pfade müssen Authelia umgehen, siehe Abschnitt 5c in `deploy/nginx-authelia.conf`. `/api/me/quick-key` bleibt dahinter.
- Bei Tippen öffnet iOS kurz die Scriptable-App, weil Scriptable-Widgets keinen Code direkt im Widget ausführen. Die Zahl im Widget aktualisiert sich beim nächsten Widget-Refresh.
- Fehlversuche je IP und Schreibaktionen je Nutzer sind begrenzt (429).

### C. BookDrop (`/data/inbox`)
Optional einen Bind-Mount auf `/data/inbox` setzen; abgelegte `.epub`-, `.mobi`- und `.azw3`-Dateien werden im Intervall `INGEST_INTERVAL_SECS` automatisch importiert, sobald sie mindestens 10 Sekunden unverändert sind. Unvollständige oder unbrauchbare Dateien landen in `/data/inbox/fehlerhaft`.

---

## 6. Backup & Sicherheit

### Backup

Alle Daten liegen im Volume `library_data` unter `/data`:

| Pfad | Inhalt | Im Gesamtbackup |
| --- | --- | --- |
| `library.sqlite` (+ `-wal`, `-shm`) | Datenbank im WAL-Modus | nur als Snapshot (siehe unten) |
| `books/` | E-Book-Dateien | ja |
| `covers/` | Cover-Bilder | ja |
| `public_drops/` | Öffentliche Ablage | ja |
| `backups/` | Datenbank-Snapshots der App (`library-JJJJ-MM-TT.sqlite`) | ja |
| `inbox/`, `tmp/`, `quarantine/` | Eingang, Zwischendateien, Quarantäne | nein |

**Wichtig:** Die laufende `library.sqlite` nicht einfach mitkopieren. Im WAL-Modus liegen Änderungen zeitweise in `library.sqlite-wal`; eine Kopie im laufenden Betrieb kann inkonsistent sein. Stattdessen einen der beiden Wege nutzen.

**Weg A, ohne Stopp (empfohlen):**

1. Konsistenten Datenbank-Snapshot anlegen: in der App unter **Tools > Nacht-Jobs** auf **Jetzt sichern** oder den Nachtlauf abwarten. Er erzeugt `/data/backups/library-JJJJ-MM-TT.sqlite` per `VACUUM INTO`.
2. Direkt danach Medien und Snapshots archivieren, die Live-Datenbank ausgenommen:

```bash
docker run --rm -v library_library_data:/data:ro -v /backup:/backup alpine \
  tar czf "/backup/library-full-$(date +%F).tar.gz" -C /data \
  --exclude=./library.sqlite --exclude=./library.sqlite-wal --exclude=./library.sqlite-shm \
  --exclude=./search.db --exclude=./search.db-wal --exclude=./search.db-shm \
  --exclude=./tmp --exclude=./inbox --exclude=./quarantine .
```

Bücher, die zwischen Snapshot und Archiv hinzukommen, sind im Archiv, aber nicht in der Datenbank; der nächtliche Integritätscheck verschiebt sie nach dem Restore in die Quarantäne. Deshalb Snapshot und Archiv unmittelbar nacheinander erstellen.

**Weg B, kontrollierter Stopp:** `docker compose stop library`, danach das komplette Volume archivieren (`tar czf ... -C /data .`), anschließend `docker compose start library`. Beim Stoppen schreibt SQLite die WAL-Datei zurück; die Kopie ist konsistent. Die Datei `search.db` (Volltextindex) ist nicht nötig: Sie wird nach einem Restore automatisch neu aufgebaut, wenn die Textsuche eingeschaltet ist.

**Externe Kopie und Aufbewahrung:** Die Snapshots unter `/data/backups/` liegen im selben Volume und ersetzen kein Backup. Archive regelmäßig auf ein anderes Gerät kopieren, zum Beispiel 7 tägliche und 4 wöchentliche Stände, davon mindestens einer außer Haus. Die App selbst bewahrt nur `backup_keep_days` Datenbank-Snapshots auf.

**Abgrenzung JSON-/CSV-Export:** Der Export unter **Tools > Export & Backup** enthält Katalogdaten zum Weiterverwenden oder Migrieren, aber keine Buchdateien, Cover, Regale anderer Nutzer oder Einstellungen. Er ist kein Ersatz für das Gesamtbackup und wird für den Restore nicht verwendet.

### Restore und Restore-Test

Immer zuerst in ein **leeres, separates** Volume zurückspielen und prüfen; das produktive Volume bleibt dabei unberührt.

```bash
docker volume create library_restore_test
docker run --rm -v library_restore_test:/data -v /backup:/backup alpine sh -c '
  tar xzf /backup/library-full-JJJJ-MM-TT.tar.gz -C /data &&
  cp "$(ls -1 /data/backups/library-*.sqlite | sort | tail -n 1)" /data/library.sqlite'
docker run --rm -v library_restore_test:/data ghcr.io/moritzhammer/library:latest verify-restore /data
```

`verify-restore` startet keinen Server. Es prüft `PRAGMA integrity_check`, zählt Nutzer, Bücher, Lesestände und Regalzuordnungen und vergleicht jede Buchdatei per SHA-256. Fehlende oder veränderte Dateien und fehlende Cover werden aufgelistet; der Exit-Code ist dann `2`. Bei Weg B liegt die Datenbank bereits als `library.sqlite` im Archiv, der `cp`-Schritt entfällt.

Wenn die Prüfung `Ergebnis: OK` meldet, das Test-Volume als neues Daten-Volume einbinden oder die Dateien in das (vorher gesicherte) produktive Volume übernehmen. Danach `docker volume rm library_restore_test`.

Den Restore-Test mindestens vierteljährlich und vor größeren Updates durchführen. Automatisiert prüft `cargo test` denselben Ablauf (`backup_verify::tests`).

### Zurück auf eine ältere Version
Stellt ein Update die Datenbank um, legt die App vorher automatisch `/data/backups/vor-update-<Zeit>-schema-<Nr>.sqlite` an (die letzten drei bleiben). Zurück geht es so: Container stoppen, diese Datei als `/data/library.sqlite` einsetzen, `library.sqlite-wal` und `library.sqlite-shm` entfernen und den Container mit der alten `LIBRARY_VERSION` starten. Änderungen seit dem Update gehen dabei verloren.

### Mehrere Nutzer: Isolation und Teilen
- Jeder Nutzer sieht nur seine eigenen Bücher. Freigeben kann nur der Besitzer, im Buchdetail über „Für andere Nutzer freigeben“. In der Bibliothek zeigen die Filter „Geteilt“ und „Alle“ freigegebene Bücher anderer Nutzer.
- **Update von einer älteren Version:** Bestehende Bücher mit Besitzer sind nach der Migration privat. Soll der bisherige Bestand für alle sichtbar bleiben: `sqlite3 /data/library.sqlite "UPDATE books SET shared = 1;"` (Container vorher stoppen oder eine Sicherung anlegen).
- Wird ein Nutzer gelöscht, werden seine nicht freigegebenen Bücher für alle unsichtbar.

### Härtung
- `AUTH_MODE=authelia` erfordert zwingend ein nicht-leeres `TRUSTED_PROXIES` (Fail-Closed-Standard in `docker-compose.yml` und `.env.example`: `127.0.0.1/32`). Ohne gültige Einträge startet der Server im Authelia-Modus nicht; Anfragen von nicht gelisteten IPs werden mit `403` abgewiesen.
- **Proxy-Vertrauen & Netzwerktrennung:** Standardempfehlung ist ein dediziertes Docker-Proxy-Netz (ohne veröffentlichten Host-Port `ports:`) oder die Einschränkung von `TRUSTED_PROXIES` auf die konkrete `/32`-IP des Reverse Proxys (z. B. `172.20.0.2/32`). Niemals breite CIDR-Bereiche wie `0.0.0.0/0`, `10.0.0.0/8`, `172.16.0.0/12` oder `192.168.0.0/16` eintragen, da sonst jeder Host oder Container in diesen Netzen `Remote-User`-Header fälschen kann.
- **Bind-Adresse (`0.0.0.0:8085`):** `docker-compose.yml` und `.env.example` binden den Host-Port standardmäßig auf `0.0.0.0:8085` (`LIBRARY_BIND_ADDR=0.0.0.0`, Container-intern `BIND_ADDR=0.0.0.0:8080`), damit externe Proxys und Portainer direkt verbinden können. Läuft der Reverse Proxy auf demselben Host, `LIBRARY_BIND_ADDR=127.0.0.1` setzen (oder `ports:` im dedizierten Proxy-Netz ganz entfernen); bei externem Proxy Port `8085` per Host-Firewall ausschließlich für die Proxy-IP freigeben und öffentlich nur `443/TCP` über den Reverse Proxy bereitstellen.
- **Container-Härtung (`docker-compose.yml`):**
  - Ausführung als Non-Root-User (`library`, UID `1000`) mit `security_opt: [no-new-privileges:true]` und `cap_drop: [ALL]`.
  - Schreibgeschütztes Root-Dateisystem (`read_only: true`) mit begrenztem `tmpfs` unter `/tmp` (`/tmp:rw,noexec,nosuid,nodev,size=128m`) und schreibbarem Daten-Volume `library_data:/data`.
  - Ressourcenlimits via `mem_limit: ${LIBRARY_MEM_LIMIT:-512m}` (mit `MALLOC_ARENA_MAX=2`) und `pids_limit: 128`.
- **Öffentliche Ablage & Anfragen (`/api/public/drops*`, `/api/public/requests`):** Sind in einer frischen Installation standardmäßig deaktiviert. Für externe Downloads und Anfragen empfiehlt sich eine PIN (`PUBLIC_DROPS_PIN`). Ein ungeschützter Zugriff ohne PIN startet nur nach ausdrücklicher Freigabe (`PUBLIC_DROPS_ALLOW_UNAUTHENTICATED=true`). Der angemeldete Admin kann Dateien weiterhin unter `/api/admin/drops/*` verwalten und als ZIP testen.
- **Update von einer älteren Version:** Bestehende Installationen, bei denen bereits Dateien in der öffentlichen Ablage hinterlegt sind, erhalten beim Start einen Warnhinweis im Log und einen Hinweis in den Tools, bis `PUBLIC_DROPS_PIN` (oder `PUBLIC_DROPS_ALLOW_UNAUTHENTICATED=true`) gesetzt wird.
- Öffentliche Endpunkte (`/api/public/suggestions`, `/api/public/requests`, `/api/public/search`, `/api/public/drops/zip`) sind per IP-Rate-Limit und Honeypot-Feld geschützt; private Bücher (`is_private = 1`), Notizen, Dateipfade und E-Mail-Adressen werden öffentlich niemals ausgeliefert.

---

## 7. Neue Version veröffentlichen und einspielen

Ein Push auf `main` startet nur die Tests. Ein neues Docker-Image entsteht erst, wenn auf GitHub ein Release veröffentlicht wird.

### Release veröffentlichen
1. Version in `Cargo.toml`, `Cargo.lock` und `docker-compose.yml` (`LIBRARY_VERSION`) anheben (zum Beispiel `0.2.0`; ein Test prüft, dass Compose und Cargo übereinstimmen), committen und auf `main` pushen. Die Tests in **Actions** müssen grün sein.
2. Auf GitHub unter **Releases > Draft a new release** einen neuen Tag `v0.2.0` auf `main` anlegen, **Generate release notes** wählen und **Publish release** klicken.
   Alternativ per CLI: `gh release create v0.2.0 --target main --generate-notes`
3. GitHub Actions führt die Tests erneut aus und veröffentlicht danach das Image mit den Tags `0.2.0`, `0.2`, `latest` und `sha-<commit>`.

Der Workflow bricht ab, wenn der Tag nicht dem Muster `vX.Y.Z` entspricht oder nicht zur Version in `Cargo.toml` passt; `/api/health` meldet so immer die tatsächliche Version.

**Pre-Release:** Mit dem Haken **Set as a pre-release** (Tag zum Beispiel `v0.3.0-rc.1`, passend in `Cargo.toml`) entsteht nur das Image `0.3.0-rc.1`; `latest` bleibt unverändert. Zum Testen das Image in einem separaten Stack mit diesem Tag starten.

**Testbuild ohne Release:** Unter **Actions > Test & Release Docker Image > Run workflow** lässt sich ein beliebiger Branch bauen. Das Image erhält nur den Tag `sha-<commit>` und ändert `latest` nicht.

### Update einspielen
1. Backup anlegen: Gesamtbackup aus Abschnitt 6 (Weg A oder B) oder mindestens ein Datenbank-Backup in der App unter **Tools > Nacht-Jobs, EPUB->MOBI & SQLite-Backups**. Das Datenbank-Backup reicht für einen Rollback nach Migrationen, enthält aber keine Bücher und Cover.
2. Ist in Portainer `LIBRARY_VERSION` gesetzt, dort die neue Version eintragen; sonst gilt die Version aus dem Repository. Dann den Stack mit **Pull and redeploy** aktualisieren, beziehungsweise:
   ```bash
   docker compose pull && docker compose up -d
   ```
3. `curl http://127.0.0.1:8085/api/health` muss die neue Version melden.

### Zurück auf eine ältere Version
`LIBRARY_VERSION` auf die vorherige Version setzen (zum Beispiel `0.3.47`) und neu deployen. Hat die neuere Version Datenbank-Migrationen ausgeführt, startet die ältere Version mit dieser Datenbank nicht mehr; dann zusätzlich das Backup von vor dem Update zurückspielen.

## 8. Öffentliche Demo

Mit `AUTH_MODE=demo` läuft eine Demo, die jeder ohne Konto ausprobieren kann. Sie gehört in einen **eigenen Container** (`docker-compose.demo.yml`), nie in die echte Instanz.

- Jeder Besucher bekommt per Cookie ein eigenes Konto mit 14 Beispielbüchern (gemeinfrei), Lesestand, Verlauf, Zitaten, Regalen, Wunschliste und Jahresziel. Besucher sehen einander nicht.
- Konten und ihre Bücher werden nach `DEMO_TTL_HOURS` (Standard 6) automatisch gelöscht, `DEMO_MAX_USERS` (Standard 200) begrenzt die Zahl, und pro Adresse gibt es höchstens 30 neue Sitzungen pro Stunde.
- Der gelbe Hinweis bietet "Neu starten" (frische Beispieldaten) und einen Link zum Projekt (`DEMO_HOME_URL`).
- Erlaubt ist nur, was die eigenen Daten betrifft (Bücher, Lesestand, Zitate, Regale, Tags, Ziele, Statistik). Gesperrt (403): Uploads und Dateien, Inbox, Metadaten- und Cover-Suche im Netz, Cover-Abruf von Adressen, Jobs, Sicherungen, Lesekreis, öffentliche Seiten und Profile, OPDS, KOReader, Freigabelinks, Benachrichtigungen.
- `OPDS_TOKEN`, `HARDCOVER_API_KEY`, `GOOGLE_BOOKS_API_KEY`, `ADMIN_USER` und weitere Zugänge werden im Demo-Modus gar nicht gelesen, Hintergrunddienste (Jobs, Volltext, Inbox) laufen nicht, niemand ist Admin.
- Die Daten liegen im Arbeitsspeicher (`tmpfs`). Ein Neustart leert die Demo.

Proxy: eigener Host (z. B. `library-demo.example.com`) auf `library-demo:8080`, **ohne Authelia**, mit HTTPS. Der Proxy muss `X-Forwarded-For` und `X-Forwarded-Proto` setzen (Nginx Proxy Manager tut das), seine Adresse steht in `TRUSTED_PROXIES`.
