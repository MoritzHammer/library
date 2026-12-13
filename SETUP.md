# Einrichtungs- & Betriebsanleitung

Diese Anleitung beschreibt das Self-Hosting von **Bibliothek** mit Docker Compose / Portainer, Nginx Proxy Manager (NPM) und Authelia ForwardAuth.

| Komponente | Beispiel / Empfehlung |
| --- | --- |
| **Docker-Host** | `<DOCKER_HOST_IP>` (z. B. `192.0.2.10`) |
| **Container-Management** | **Portainer** oder `docker compose` (Stack-Name: `library`) |
| **Host-Port** | **`127.0.0.1:8085`** (`${LIBRARY_BIND_ADDR:-127.0.0.1}:${LIBRARY_PORT:-8085}:8080`) |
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
LIBRARY_BIND_ADDR=127.0.0.1
LIBRARY_PORT=8085
AUTH_MODE=authelia
DEFAULT_USER=local
ADMIN_USER=moritz
TRUSTED_PROXIES=127.0.0.1/32
OPDS_TOKEN=<erzeuge-mit-openssl-rand-hex-24>
KOREADER_SYNC_KEY=
ANNAS_ENABLED=false
ANNAS_BASE_URL=
ANNAS_SECRET_KEY=
PUBLIC_DROPS_PIN=
PUBLIC_DROPS_ALLOW_UNAUTHENTICATED=false
GOOGLE_BOOKS_API_KEY=
HARDCOVER_API_KEY=
INGEST_INTERVAL_SECS=30
MAX_UPLOAD_MB=500
```

> **Wichtig zu `TRUSTED_PROXIES` und `LIBRARY_BIND_ADDR`:**
> - `AUTH_MODE=authelia` verlangt zwingend mindestens eine gültige IP oder ein CIDR-Netz in `TRUSTED_PROXIES` (ohne gültige Einträge bricht der Start ab und geschützte Anfragen werden abgewiesen).
> - `docker-compose.yml` bindet Port `8085` standardmäßig nur an `127.0.0.1` (`LIBRARY_BIND_ADDR=127.0.0.1`), damit kein LAN-Client den Reverse Proxy umgehen kann. Läuft der Reverse Proxy in einem Docker-Bridge-Netz oder auf einem anderen Host, die konkrete Proxy-IP bzw. das Proxy-Subnetz in `TRUSTED_PROXIES` eintragen (z. B. `172.18.0.2/32`) und bei Bedarf `LIBRARY_BIND_ADDR` anpassen.
> - **Tipp zum lokalen Test:** Zum kurzen Testen ohne Authelia kann temporär `AUTH_MODE=none` gesetzt werden. Im Produktivbetrieb unbedingt `AUTH_MODE=authelia` verwenden.

5. Klicke auf **Deploy the stack**. [docker-compose.yml](docker-compose.yml) zieht das vorgebaute Image **`ghcr.io/moritzhammer/library:latest`**, sodass Updates in wenigen Sekunden ohne Build-CPU eingespielt werden.
6. Funktion prüfen:
   ```bash
   curl http://127.0.0.1:8085/api/health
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
   - **Forward Hostname / IP:** `<DOCKER_HOST_IP>` *(oder Container-Name `library` im gemeinsamen Docker-Netz)*
   - **Forward Port:** `8085` *(bzw. `8080` im gemeinsamen Docker-Netz)*
   - **Block Common Exploits:** Aktiv
   - **Websockets Support:** Aktiv
2. Tab **SSL**:
   - Let's Encrypt oder Wildcard-Zertifikat für `*.example.com` wählen.
   - **Force SSL** und **HTTP/2 Support** aktivieren. *(HTTPS ist Voraussetzung für den Kamera-ISBN-Scanner im Browser.)*
3. Tab **Advanced** -> **Custom Nginx Configuration**:
   - Inhalt aus [deploy/nginx-authelia.conf](deploy/nginx-authelia.conf) übernehmen und `authelia:9091` sowie `https://auth.example.com` an dein Setup anpassen.
   - *Wichtig:*
     - **`/`**, **`/u/<benutzername>`** und **`/api/public/*`** bleiben bewusst ohne Authelia erreichbar (öffentliche Profile, Wunschlisten, Buchvorschläge, öffentliche Buchanfragen & bereitgestellte Downloads).
     - **`/app`** und alle privaten **`/api/*`**-Endpunkte sind durch **Authelia ForwardAuth** geschützt.
     - **`/opds`** und **`/koreader`** umgehen Authelia, authentifizieren sich über persönliche Sync-Tokens bzw. `OPDS_TOKEN` / `KOREADER_SYNC_KEY` und akzeptieren **keine** `Remote-User`-Header.

---

## 5. BookBuddy+, OPDS, KOReader & BookDrop

### A. BookBuddy+ & Goodreads Migration
1. **Import:** CSV unter **Tools -> CSV-Import** hochladen. Optional lässt sich festlegen, dass alle Bücher ohne ein bestimmtes Tag/Regal (Standard: `Kindle`) als **physisch** markiert werden und/oder nur vorhandene Bücher aktualisiert werden.
2. **Export:** Unter **Tools -> Export & Backup** als BookBuddy+ CSV, Standard-CSV oder JSON herunterladen.

### B. OPDS 1.2 & KOReader Progress Sync
- **OPDS-Katalog:** Persönliche URL aus **Tools -> OPDS** (`/opds/u/<sync-token>`) im E-Reader eintragen.
- **KOReader Progress Sync:** Unter *Progress Sync -> Custom sync server* `https://library.example.com/koreader`, Benutzernamen und persönlichen Sync-Key (aus **Tools**) eintragen.

### C. BookDrop (`/data/inbox`)
Optional einen Bind-Mount auf `/data/inbox` setzen; abgelegte `.epub`-, `.mobi`- und `.azw3`-Dateien werden im Intervall `INGEST_INTERVAL_SECS` automatisch importiert.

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
  --exclude=./tmp --exclude=./inbox --exclude=./quarantine .
```

Bücher, die zwischen Snapshot und Archiv hinzukommen, sind im Archiv, aber nicht in der Datenbank; der nächtliche Integritätscheck verschiebt sie nach dem Restore in die Quarantäne. Deshalb Snapshot und Archiv unmittelbar nacheinander erstellen.

**Weg B, kontrollierter Stopp:** `docker compose stop library`, danach das komplette Volume archivieren (`tar czf ... -C /data .`), anschließend `docker compose start library`. Beim Stoppen schreibt SQLite die WAL-Datei zurück; die Kopie ist konsistent.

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

### Mehrere Nutzer: Isolation und Teilen
- Jeder Nutzer sieht nur seine eigenen Bücher. Freigeben kann nur der Besitzer, im Buchdetail über „Für andere Nutzer freigeben“. In der Bibliothek zeigen die Filter „Geteilt“ und „Alle“ freigegebene Bücher anderer Nutzer.
- **Update von einer älteren Version:** Bestehende Bücher mit Besitzer sind nach der Migration privat. Soll der bisherige Bestand für alle sichtbar bleiben: `sqlite3 /data/library.sqlite "UPDATE books SET shared = 1;"` (Container vorher stoppen oder eine Sicherung anlegen).
- Wird ein Nutzer gelöscht, werden seine nicht freigegebenen Bücher für alle unsichtbar.

### Härtung
- `AUTH_MODE=authelia` erfordert zwingend ein nicht-leeres `TRUSTED_PROXIES` (z. B. `127.0.0.1/32` oder die konkrete Proxy-IP/CIDR). Ohne gültige Einträge startet der Server im Authelia-Modus nicht; zusätzlich lehnt die Auth-Middleware Anfragen bei leerem `TRUSTED_PROXIES` mit `403` ab.
- `docker-compose.yml` bindet den Host-Port standardmäßig nur an `127.0.0.1` (`LIBRARY_BIND_ADDR=127.0.0.1`), sodass Port `8085` weder im LAN noch direkt von außen erreichbar ist (nur `443/TCP` über den Reverse Proxy freigeben).
- **Öffentliche Ablage & Anfragen (`/api/public/drops*`, `/api/public/requests`):** Sind in einer frischen Installation standardmäßig deaktiviert. Für externe Downloads und Anfragen empfiehlt sich eine PIN (`PUBLIC_DROPS_PIN`). Ein ungeschützter Zugriff ohne PIN startet nur nach ausdrücklicher Freigabe (`PUBLIC_DROPS_ALLOW_UNAUTHENTICATED=true`). Der angemeldete Admin kann Dateien weiterhin unter `/api/admin/drops/*` verwalten und als ZIP testen.
- **Externe Integration (Anna's Archive):** Suche, Direktimport und zugehörige Nacht-Jobs sind standardmäßig deaktiviert und führen keine externen Abrufe aus. Sie werden erst mit `ANNAS_ENABLED=true` freigeschaltet. Für Mitgliedsfunktionen (`ANNAS_SECRET_KEY`) muss zusätzlich `ANNAS_BASE_URL` explizit als `https://`-URL konfiguriert sein; der Schlüssel wird niemals an automatisch ermittelte Mirrors oder über Weiterleitungen gesendet. Die rechtliche Zulässigkeit der genutzten Inhalte und bereitgestellten Dateien liegt beim Betreiber.
- **Update von einer älteren Version:** Bestehende Installationen, bei denen bereits `ANNAS_SECRET_KEY` / `ANNAS_BASE_URL` gesetzt oder Dateien in der öffentlichen Ablage hinterlegt sind, erhalten beim Start einen Warnhinweis im Log und einen Hinweis in den Tools, bis `ANNAS_ENABLED=true` bzw. `PUBLIC_DROPS_PIN` (oder `PUBLIC_DROPS_ALLOW_UNAUTHENTICATED=true`) gesetzt wird.
- Öffentliche Endpunkte (`/api/public/suggestions`, `/api/public/requests`, `/api/public/search`, `/api/public/drops/zip`) sind per IP-Rate-Limit und Honeypot-Feld geschützt; private Bücher (`is_private = 1`), Notizen, Dateipfade und E-Mail-Adressen werden öffentlich niemals ausgeliefert.

  ---

## 7. Neue Version veröffentlichen und einspielen

Ein Push auf `main` startet nur die Tests. Ein neues Docker-Image entsteht erst, wenn auf GitHub ein Release veröffentlicht wird.

### Release veröffentlichen
1. Version in `Cargo.toml` anheben (zum Beispiel `0.2.0`), committen und auf `main` pushen. Die Tests in **Actions** müssen grün sein.
2. Auf GitHub unter **Releases > Draft a new release** einen neuen Tag `v0.2.0` auf `main` anlegen, **Generate release notes** wählen und **Publish release** klicken.
   Alternativ per CLI: `gh release create v0.2.0 --target main --generate-notes`
3. GitHub Actions führt die Tests erneut aus und veröffentlicht danach das Image mit den Tags `0.2.0`, `0.2`, `latest` und `sha-<commit>`.

Der Workflow bricht ab, wenn der Tag nicht dem Muster `vX.Y.Z` entspricht oder nicht zur Version in `Cargo.toml` passt; `/api/health` meldet so immer die tatsächliche Version.

**Pre-Release:** Mit dem Haken **Set as a pre-release** (Tag zum Beispiel `v0.3.0-rc.1`, passend in `Cargo.toml`) entsteht nur das Image `0.3.0-rc.1`; `latest` bleibt unverändert. Zum Testen das Image in einem separaten Stack mit diesem Tag starten.

**Testbuild ohne Release:** Unter **Actions > Test & Release Docker Image > Run workflow** lässt sich ein beliebiger Branch bauen. Das Image erhält nur den Tag `sha-<commit>` und ändert `latest` nicht.

### Update einspielen
1. Backup anlegen: Gesamtbackup aus Abschnitt 6 (Weg A oder B) oder mindestens ein Datenbank-Backup in der App unter **Tools > Nacht-Jobs, EPUB->MOBI & SQLite-Backups**. Das Datenbank-Backup reicht für einen Rollback nach Migrationen, enthält aber keine Bücher und Cover.
2. In Portainer den Stack mit **Pull and redeploy** aktualisieren, beziehungsweise:
   ```bash
   docker compose pull && docker compose up -d
   ```
3. `curl http://127.0.0.1:8085/api/health` muss die neue Version melden.

### Zurück auf eine ältere Version
Im Compose `image:` auf die vorherige Version setzen (zum Beispiel `ghcr.io/moritzhammer/library:0.1.0`) und neu deployen. Hat die neuere Version Datenbank-Migrationen ausgeführt, startet die ältere Version mit dieser Datenbank nicht mehr; dann zusätzlich das Backup von vor dem Update zurückspielen.
- Container läuft mit `security_opt: no-new-privileges:true` und Non-Root-User (`library`).
