# Einrichtungs- & Betriebsanleitung

Diese Anleitung beschreibt das Self-Hosting von **Bibliothek** mit Docker Compose / Portainer, Nginx Proxy Manager (NPM) und Authelia ForwardAuth.

| Komponente | Beispiel / Empfehlung |
| --- | --- |
| **Docker-Host** | `<DOCKER_HOST_IP>` (z. B. `192.0.2.10`) |
| **Container-Management** | **Portainer** oder `docker compose` (Stack-Name: `library`) |
| **Host-Port** | **`8085`** (`8085:8080`, über `LIBRARY_PORT` anpassbar) |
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
LIBRARY_PORT=8085
AUTH_MODE=authelia
DEFAULT_USER=local
ADMIN_USER=moritz
TRUSTED_PROXIES=172.16.0.0/12,10.0.0.0/8,127.0.0.1/32
OPDS_TOKEN=<erzeuge-mit-openssl-rand-hex-24>
KOREADER_SYNC_KEY=
ANNAS_BASE_URL=
ANNAS_SECRET_KEY=
PUBLIC_DROPS_PIN=
GOOGLE_BOOKS_API_KEY=
HARDCOVER_API_KEY=
INGEST_INTERVAL_SECS=30
MAX_UPLOAD_MB=500
```

> **Tipp zum lokalen Test:** Zum kurzen Testen ohne Authelia kann temporär `AUTH_MODE=none` gesetzt werden. Im Produktivbetrieb unbedingt `AUTH_MODE=authelia` verwenden.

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
Alle Daten liegen im Volume `library_data` unter `/data` (`library.sqlite`, `books/`, `covers/`, `public_drops/`):

```bash
docker run --rm -v library_library_data:/data -v /backup:/backup alpine \
  tar czf "/backup/library-$(date +%F).tar.gz" -C /data .
```

### Härtung
- `TRUSTED_PROXIES` auf die eigenen Proxy-Subnetze bzw. die Proxy-IP einschränken, damit kein Gerät im LAN `Remote-User`-Header direkt an Port `8085` einschleusen kann.
- Port `8085` darf **nicht** direkt nach außen im Router/Firewall freigegeben werden (nur `443/TCP` über den Reverse Proxy).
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
1. Backup anlegen: Volume-Archiv aus Abschnitt 6 oder mindestens ein Datenbank-Backup in der App unter **Tools > Nacht-Jobs, EPUB->MOBI & SQLite-Backups**. Das Datenbank-Backup reicht für einen Rollback nach Migrationen, enthält aber keine Bücher und Cover.
2. In Portainer den Stack mit **Pull and redeploy** aktualisieren, beziehungsweise:
   ```bash
   docker compose pull && docker compose up -d
   ```
3. `curl http://127.0.0.1:8085/api/health` muss die neue Version melden.

### Zurück auf eine ältere Version
Im Compose `image:` auf die vorherige Version setzen (zum Beispiel `ghcr.io/moritzhammer/library:0.1.0`) und neu deployen. Hat die neuere Version Datenbank-Migrationen ausgeführt, startet die ältere Version mit dieser Datenbank nicht mehr; dann zusätzlich das Backup von vor dem Update zurückspielen.
- Container läuft mit `security_opt: no-new-privileges:true` und Non-Root-User (`library`).
