# Projekt-Aufgaben (TODO)

## 1. Live-Testuser parallel zu Authelia umsetzen

### Ziel
Freunde und Tester sollen die Anwendung über einen eigenen Zugang (`testuser`) mit Live-Daten ausprobieren können, ohne dass ein Authelia-Account benötigt wird oder administrative Bereiche gefährdet sind.

### Rahmenbedingungen & Sicherheit
- Der Zugang darf nur aktiv sein, wenn die neue Umgebungsvariable `TEST_USER_TOKEN` explizit gesetzt ist.
- Der Nutzername für diese Sitzungen lautet fest `testuser` und darf niemals den Rechten von `ADMIN_USER` entsprechen.
- Zugriff auf die öffentliche E-Book-Ablage (`public_drops.rs`) bleibt weiterhin strikt auf `ADMIN_USER` beschränkt.
- Keine neuen externen Cargo-Crates oder Node-Abhängigkeiten einführen.

### Umsetzungsschritte
1. **Konfiguration erweitern (`src/config.rs`):**
   - Optionale Umgebungsvariable `TEST_USER_TOKEN` einlesen (Standard: deaktiviert, wenn leer oder nicht gesetzt).
2. **Login-Endpunkt unter `/api/public/*` anlegen (`src/auth.rs` / `src/main.rs`):**
   - Route `POST /api/public/test-login` bereitstellen (umgeht Authelia über die bestehende Public-Ausnahme).
   - Übergebenes Token im Constant-Time-Vergleich gegen `TEST_USER_TOKEN` prüfen.
   - Bei Erfolg ein Sitzungs-Cookie (`HttpOnly`, `Secure`, `SameSite=Lax`) mit dem Token setzen.
   - Zusätzlich einen Logout-Endpunkt `POST /api/public/test-logout` bereitstellen, der das Cookie löscht.
3. **Auth-Extractor anpassen (`src/auth.rs`):**
   - Bei Anfragen unter `/app` und `/api/*` zuerst prüfen, ob `TEST_USER_TOKEN` aktiv ist und ein gültiges Test-Cookie oder ein passender `X-Test-Token`-Header vorliegt.
   - Trifft dies zu, den Benutzerkontext auf `testuser` setzen und die Prüfung des `Remote-User`-Headers überspringen.
   - Andernfalls unverändert auf `Remote-User` (Authelia) bzw. den bestehenden Modus zurückfallen.
4. **Frontend-Login-Maske ergänzen (`web/index.html`, `web/js/public.js`):**
   - Auf der öffentlichen Startseite (`/`) einen unauffälligen Zugang für Tester einbauen, über den das Token eingegeben und `POST /api/public/test-login` aufgerufen wird.
   - Nach erfolgreichem Login automatisch auf `/app` weiterleiten.
   - Im App-Menü für den aktiven `testuser` eine deutliche Abmelde-Schaltfläche anzeigen.
5. **Optionale Daten-Bereinigung (`src/jobs.rs`):**
   - Im bestehenden Nacht-Job einen optionalen Task vorsehen, der auf Wunsch angelegte Bücher, Regale, Leselogs und Zitate des Benutzers `testuser` bereinigt, damit die Demo-Umgebung sauber bleibt.
6. **Dokumentation & Verifikation (`SETUP.md`):**
   - Die neue Variable `TEST_USER_TOKEN` und die nötige Reverse-Proxy-Regel (Freigabe von `/app` bei vorhandenem Test-Cookie oder direkter Aufruf über `/api/public/test-login`) in `SETUP.md` dokumentieren.
   - Prüfen, dass ohne gesetztes `TEST_USER_TOKEN` keinerlei Bypass möglich ist und `testuser` keinen Zugriff auf Admin-Funktionen hat.

---

## 2. Browser-unabhängigen ISBN-Barcode-Scanner umsetzen

### Ziel
Der Kamera-Scanner (`web/js/scanner.js`) soll EAN-13/ISBN-Barcodes zuverlässig auf allen gängigen Browsern (insbesondere iOS Safari, macOS Safari und Firefox) erkennen, ohne externe CDNs oder einen Build-Step zu verwenden.

### Problembeschreibung
Aktuell nutzt der Scanner ausschließlich die native `BarcodeDetector`-API. In Safari und Firefox fehlt diese Schnittstelle, weshalb trotz funktionierender Kamera eine Fehlermeldung erscheint und die ISBN manuell eingetippt werden muss.

### Umsetzungsschritte
1. **Feature-Detection beibehalten (`web/js/scanner.js`):**
   - Weiterhin zuerst prüfen, ob `window.BarcodeDetector` existiert und das Format `ean_13` unterstützt. Auf unterstützten Browsern bleibt der bestehende native Scan-Ablauf unverändert aktiv.
2. **Lokalen WASM-Fallback integrieren (`web/js/vendor/`):**
   - Eine kompakte, selbst gehostete WebAssembly-Bibliothek für 1D-Barcodes (z. B. `zbar-wasm` oder `zxing-wasm` als ES-Modul samt `.wasm`-Datei) lokal unter `web/js/vendor/` ablegen, damit `rust-embed` sie direkt in das Binary einbettet.
3. **Canvas-Scan-Loop für Fallback-Browser (`web/js/scanner.js`):**
   - Falls `BarcodeDetector` nicht verfügbar ist, regelmäßig (z. B. alle 250 ms) Bilddaten aus dem laufenden `<video>`-Element über ein unsichtbares `<canvas>` auslesen.
   - Den Bildausschnitt auf den zentralen Scan-Bereich begrenzen, um die CPU-Last auf Mobilgeräten gering zu halten, und an den lokalen WASM-Decoder übergeben.
4. **UI-Feedback anpassen (`web/js/scanner.js`, `web/index.html`):**
   - Die Fehlermeldung zur fehlenden Browser-Unterstützung entfernen.
   - Das Feld zur manuellen ISBN-Eingabe dauerhaft als unaufdringliche Alternative unterhalb des Kamerabilds belassen.
5. **Service Worker & Asset-Embedding aktualisieren (`web/sw.js`, `src/assets.rs`):**
   - Cache-Versionen in `web/sw.js` hochzählen und die neuen Dateien unter `web/js/vendor/` im Cache berücksichtigen.
   - `touch src/assets.rs` ausführen, damit alle Frontend-Änderungen neu eingebettet werden.
6. **Pflicht-Checks & Test:**
   - Prüfen, dass keine Em-Dashes (`—`) in `web/` oder `src/` enthalten sind und `node --check` fehlerfrei durchläuft.
   - Kamera-Scan und Serien-Scan auf einem Gerät ohne native `BarcodeDetector`-API (iOS Safari oder Firefox) mit einer realen Buch-ISBN testen.