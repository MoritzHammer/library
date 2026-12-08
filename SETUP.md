# Einrichtungs- & Betriebsanleitung (`library.moritzhammer.de`)

Diese Anleitung ist exakt auf deinen Server-Aufbau abgestimmt:

| Komponente | Wert in deinem Setup |
| --- | --- |
| **Docker-Host (Proxmox)** | `192.168.178.90` (LAN `192.168.178.0/24`) |
| **Container-Management** | **Portainer** (Stack-Name: `library`) |
| **Host-Port** | **`8085`** (`8085:8080` -> kein Konflikt mit `website:8080`, `vaultwarden:8081`, `filebrowser:8082`, `beszel:8090`, `dozzle:8888`) |
| **Reverse Proxy** | **Nginx Proxy Manager** (`http://192.168.178.90:81`) |
| **SSO / 2FA** | **Authelia** (ForwardAuth) |
| **Domain / DNS** | **`library.moritzhammer.de`** (alternativ `library.hammermoritz.de`) via **Cloudflare** |
| **Monitoring & Dashboard** | **Uptime Kuma** (`:3001`), **Homepage Dashboard**, **WUD** (`wud.watch=false`) |

---

## 1. Cloudflare DNS anlegen (ohne `ddns-updater` anzupassen)

Lege im Cloudflare-Dashboard für `moritzhammer.de` einen **CNAME-Record** an:

- **Type:** `CNAME`
- **Name:** `library`
- **Target:** `moritzhammer.de`
- **Proxy status:** Proxied (orange Wolke)

Dadurch aktualisiert dein bestehender `ddns-updater`-Stack weiterhin nur `moritzhammer.de` (plus `hammermoritz.de` und `vpn.hammermoritz.de`), und `library.moritzhammer.de` zeigt automatisch auf deine aktuelle öffentliche IPv4.

> **Hinweis zu Cloudflare Free:** Cloudflare begrenzt einzelne HTTP-Requests im Proxy-Modus auf **100 MB**. Für einzelne oder mehrere E-Books (`.epub`/`.mobi` sind meist 1–20 MB) reicht das problemlos. Falls du sehr große Archive (> 100 MB) in einem Rutsch hochladen willst, nutze entweder den direkten Zugriff über LAN/WireGuard oder lege die Dateien über Filebrowser/SSH in den BookDrop-Ordner (`/data/inbox`).

---

## 2. Portainer Stack `library` ausrollen

1. Öffne **Portainer** -> **Stacks** -> **+ Add stack**.
2. **Name:** `library`
3. **Build method:** **Repository**
   - **Repository URL:** `https://github.com/MoritzHammer/library`
   - **Repository reference:** `refs/heads/main`
   - **Compose path:** `docker-compose.yml`
4. Unter **Environment variables** (Advanced mode -> Copy & Paste):

```env
LIBRARY_PORT=8085
AUTH_MODE=authelia
DEFAULT_USER=moritz
ADMIN_USER=moritz
TRUSTED_PROXIES=172.16.0.0/12,192.168.178.90/32,127.0.0.1/32
OPDS_TOKEN=<erzeuge-mit-openssl-rand-hex-24>
KOREADER_SYNC_KEY=
ANNAS_BASE_URL=https://annas-archive.org
ANNAS_SECRET_KEY=
GOOGLE_BOOKS_API_KEY=
HARDCOVER_API_KEY=
INGEST_INTERVAL_SECS=30
MAX_UPLOAD_MB=500
```

> **Tipp zum ersten Test im LAN:** Wenn du die App kurz ohne Authelia direkt unter `http://192.168.178.90:8085` testen willst, stelle `AUTH_MODE=none` ein und schalte danach für den Produktivbetrieb auf `AUTH_MODE=authelia` um.

5. Klicke auf **Deploy the stack**. Da [docker-compose.yml](docker-compose.yml) das vorgebaute Image **`ghcr.io/moritzhammer/library:latest`** (automatisch via GitHub Actions gebaut) zieht, dauert das Deployment bzw. jedes Update nur **wenige Sekunden bei nahezu 0 % CPU**.
   *(Einmalige Voraussetzung auf GitHub: Unter `GitHub -> Packages -> library -> Package settings -> Change visibility` auf **Public** stellen, damit Portainer das Image ohne Zugangsdaten ziehen kann.)*
6. Funktion prüfen (z. B. per SSH auf `192.168.178.90`):
   ```bash
   curl http://192.168.178.90:8085/api/health
   # Erwartet: {"status":"ok","version":"0.1.0"}
   ```

---

## 3. Authelia-Regel ergänzen

Ergänze in deiner Authelia-`configuration.yml` unter `access_control.rules`:

```yaml
access_control:
  rules:
    - domain: "library.moritzhammer.de"
      policy: two_factor
```

Anschließend den Stack `authelia` in Portainer neu starten.

---

## 4. Nginx Proxy Manager (`http://192.168.178.90:81`) einrichten

1. Öffne **Nginx Proxy Manager** (`http://192.168.178.90:81`, nur intern/VPN) -> **Hosts** -> **Proxy Hosts** -> **Add Proxy Host**.
2. Tab **Details**:
   - **Domain Names:** `library.moritzhammer.de`
   - **Scheme:** `http`
   - **Forward Hostname / IP:** `192.168.178.90` *(oder `library`, falls du das gemeinsame externe Proxy-Netz in `docker-compose.yml` einkommentiert hast)*
   - **Forward Port:** `8085` *(bzw. `8080` bei gemeinsamem Docker-Netz)*
   - **Block Common Exploits:** Aktiv
   - **Websockets Support:** Aktiv
3. Tab **SSL**:
   - Bestehendes Wildcard-Zertifikat für `*.moritzhammer.de` wählen oder neues Let's Encrypt Zertifikat anfordern.
   - **Force SSL** und **HTTP/2 Support** aktivieren. *(HTTPS ist auch Pflicht für den mobilen ISBN-Kamera-Scanner im Browser!)*
4. Tab **Advanced** -> **Custom Nginx Configuration**:
   - Kopiere den Inhalt aus [deploy/nginx-authelia.conf](deploy/nginx-authelia.conf) hinein.
   - Prüfe darin zwei Zeilen gegen dein bestehendes Authelia-Setup:
     - Interner Authelia-Endpoint: `http://192.168.178.90:9091/api/authz/auth-request` (oder `http://authelia:9091/...`, falls im selben Docker-Netz)
     - Externe Login-URL: `https://auth.moritzhammer.de/?rd=...` (an deine Authelia-Subdomain anpassen)
    - *Wichtig:*
      - **`/`**, **`/u/<benutzername>`** und **`/api/public/*`** bleiben bewusst **ohne Authelia** erreichbar: Besucher sehen dort, was aktive Benutzer aktuell lesen, welche physischen & digitalen Bücher im Bestand sind, die Wunschliste und können Buchvorschläge (mit Pflichtfeld Name) einreichen.
      - **`/app`** (Klick auf **„Anmelden“**) und alle privaten **`/api/*`**-Endpunkte sind vollständig durch **Authelia ForwardAuth** geschützt.
      - **Multi-User:** Jeder Benutzer, der in Authelia existiert und sich unter `https://library.moritzhammer.de/app` anmeldet, bekommt beim ersten Aufruf automatisch sein eigenes Profil, eine Standard-**Wunschliste** und ein eigenes Vorschlags-Postfach. In **Tools / OPDS -> Öffentliche Ansicht & Multi-User** kann jeder Benutzer selbst steuern, ob seine Bibliothek auf `/` sichtbar ist und ob Vorschläge angenommen werden.
      - **`/api/health`** bleibt für **Uptime Kuma** frei erreichbar; **`/opds`** und **`/koreader`** nutzen `OPDS_TOKEN` / `KOREADER_SYNC_KEY` im Container.

---

## 5. Einbindung in deine bestehenden Server-Tools

### A. Uptime Kuma (`http://192.168.178.90:3001`)
Lege zwei HTTP(s)-Monitore an:
1. **Interner Check:** `http://192.168.178.90:8085/api/health` (Typ: *HTTP(s) - Keyword*, Keyword: `"ok"`)
2. **Externer Check (inkl. SSL-Ablauf):** `https://library.moritzhammer.de/api/health` (Typ: *HTTP(s) - Keyword*, Keyword: `"ok"`)

### B. Homepage Dashboard (`homepage_dashboard`)
Die `homepage.*`-Labels stehen bereits in [docker-compose.yml](docker-compose.yml). Falls dein `homepage_dashboard` nicht über Docker-Labels, sondern per `services.yaml` konfiguriert ist, kannst du diesen Eintrag übernehmen:

```yaml
- Bibliothek:
    icon: mdi-bookshelf
    href: https://library.moritzhammer.de/app
    description: E-Books, Lesetracking & Statistik
    siteMonitor: http://192.168.178.90:8085/api/health
```

### C. WUD (`wud` / What's Up Docker)
In [docker-compose.yml](docker-compose.yml) ist bewusst `wud.watch=false` gesetzt, da der Container direkt aus deinem GitHub-Repo gebaut wird und eine SQLite-Datenbank enthält. Updates spielst du kontrolliert in Portainer über **Stacks -> `library` -> Pull and redeploy** ein (am besten nach einem Proxmox-Backup).

### D. Filebrowser (`http://192.168.178.90:8082`) & BookDrop (`/data/inbox`)
Wenn du E-Books direkt per Filebrowser hochladen willst, kommentiere in [docker-compose.yml](docker-compose.yml) den Bind-Mount für `/data/inbox` ein (z. B. `/srv/docker/library/inbox:/data/inbox`) und gib diesen Ordner in Filebrowser frei. Alle dort abgelegten `.epub`-, `.mobi`- und `.azw3`-Dateien werden alle `30` Sekunden automatisch importiert.

---

## 6. Optionale APIs, BookBuddy+, OPDS & KOReader

### A. BookBuddy+ (iPhone/iPad) & Goodreads Migration
1. **Import aus BookBuddy+:** In BookBuddy+ unter *Einstellungen -> Exportieren -> CSV* (*alle Felder einschließen*) exportieren -> in der Bibliothek **Tools / OPDS** öffnen -> CSV hochladen. Titel, Autoren, ISBN, Seitenzahlen, Serie/Band, Lesestatus, Besitzart (physisch/digital aus der Format-Spalte), 0,5-Sterne, Start-/Enddatum, aktuelle Seite, Notizen, Kategorien/Tags/Favoriten/Wunschliste (als Regale) sowie fehlende Cover werden automatisch übernommen.
2. **Export zurück nach BookBuddy+:** Unter **Tools / OPDS -> Export & Backup -> Für BookBuddy+ (CSV)** herunterladen und in BookBuddy+ importieren.

### B. OPDS 1.2 & KOReader Progress Sync
- **OPDS-Katalog:** `https://library.moritzhammer.de/opds?token=<OPDS_TOKEN>` (oder Basic Auth mit Passwort = `<OPDS_TOKEN>`).
- **KOReader Progress Sync:** Unter *Progress Sync -> Custom sync server* die URL `https://library.moritzhammer.de/koreader`, deinen Authelia-Benutzernamen und `KOREADER_SYNC_KEY` (bzw. `OPDS_TOKEN`) eintragen.

### C. Anna's Archive, Google Books & Hardcover (optional)
- **Sofort ohne API-Key aktiv:** Google Books, Deutsche Nationalbibliothek (DNB), OpenLibrary, Apple Books Cover, Goodreads Cover (Bookcover API), Project Gutenberg (Gutendex), Wikipedia Autoren-Infos.
- **Optional:** `ANNAS_SECRET_KEY` (Anna's Archive Member Fast-Download), `GOOGLE_BOOKS_API_KEY` (höheres Tageslimit), `HARDCOVER_API_KEY` (Hardcover.app GraphQL).

---

## 7. Backup, Sicherheit & Updates

### Backup (Proxmox & 3-2-1-Regel)
Alle Daten liegen in einem Volume (`library_data` unter `/data`: `library.sqlite`, `books/`, `covers/`). Durch deine Proxmox-Backups wird das Volume automatisch mitgesichert. Für einen zusätzlichen, konsistenten Offline-Export (z. B. für deinen `backup-status-container` oder Offsite-Sync):

```bash
docker run --rm -v library_library_data:/data -v /backup:/backup alpine \
  tar czf "/backup/library-$(date +%F).tar.gz" -C /data .
```

*(Hinweis: Portainer benennt das Volume als `<stackname>_library_data`, bei Stack-Name `library` also `library_library_data`.)*

### Härtung (passend zu deinem Sicherheits-Setup)
- `TRUSTED_PROXIES=172.16.0.0/12,192.168.178.90/32,127.0.0.1/32` verhindert, dass andere Geräte im LAN `Remote-User`-Header direkt an Port `8085` einschleusen können.
- UniFi Port-Forwarding bleibt ausschließlich auf `443/TCP` (NPM) beschränkt; Port `8085` darf **nicht** im UniFi Gateway nach außen freigegeben werden.
- Öffentliche Buchvorschläge (`POST /api/public/suggestions`) sind mit Pflichtfeld Name, Honeypot-Feld und IP-Rate-Limit (10 Anfragen / 10 Minuten) abgesichert; private Notizen, Dateipfade und E-Mail-Adressen werden über die öffentliche API niemals ausgeliefert.
- `security_opt: no-new-privileges:true` und Non-Root-User (`library`) im Container sind aktiv.

---

## 8. Go-Live Checkliste

- [ ] Cloudflare CNAME `library` -> `moritzhammer.de` (Proxied) angelegt
- [ ] Portainer Stack `library` aus GitHub-Repo (`main`) deployed, `AUTH_MODE=authelia` & `OPDS_TOKEN` gesetzt
- [ ] `http://192.168.178.90:8085/api/health` liefert `{"status":"ok"}`
- [ ] Authelia-Regel für `library.moritzhammer.de` aktiv
- [ ] NPM Proxy Host `library.moritzhammer.de` mit SSL + `deploy/nginx-authelia.conf` unter *Advanced* gespeichert
- [ ] Öffentliche Ansicht ohne Login unter `https://library.moritzhammer.de/` geprüft (inkl. Buchvorschlag-Formular)
- [ ] Login über `https://library.moritzhammer.de/app` -> Authelia-Benutzername erscheint oben rechts, Standard-`Wunschliste` und `Vorschläge` sind sichtbar
- [ ] Uptime-Kuma-Monitore (intern `:8085/api/health` + extern `https://library.moritzhammer.de/api/health`) angelegt
- [ ] BookBuddy+-CSV unter **Tools / OPDS** importiert
