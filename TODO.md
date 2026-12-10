# Projekt-Aufgaben (TODO)

## 1. Bibliotheks-Integration für KOReader, Onleihe und OverDrive umsetzen

### Ziel

Die Anwendung soll externe Bibliotheksangebote als zusätzliche Medienquelle integrieren. Nutzer können Bibliothekskonten hinterlegen, verfügbare E-Books und Zeitschriften durchsuchen, Magazine abonnieren und Titel direkt für KOReader bereitstellen.

### Unterstützte Quellen (erste Version)

- Onleihe 24/7
- OverDrive / Libby
- Generische OPDS-Kataloge
- Vorbereitung für weitere Bibliotheken

### Rahmenbedingungen

- Keine neuen Cloud-Dienste erforderlich.
- Integration muss optional sein.
- Keine Bibliotheks-Zugangsdaten im Klartext protokollieren.
- Bibliotheksfunktionen müssen Multi-User-fähig sein.
- KOReader-Synchronisation muss mit bestehender OPDS- und KOSync-Infrastruktur zusammenarbeiten.

### Umsetzungsschritte

1. **Neue Bibliotheksdatenquelle einführen (`src/library_sources.rs`)**
   - Neues Konzept `LibraryProvider` einführen.
   - Unterstützte Provider:
     - `Onleihe`
     - `OverDrive`
     - `OPDS`
   - Quellen einem Benutzer zuordnen.

2. **Bibliothekskonten verwalten (`src/routes/library_accounts.rs`)**
   - CRUD-API für Bibliothekszugänge.
   - Zugangsdaten verschlüsselt speichern.
   - Verbindungstest bereitstellen.

3. **Katalogsuche (`src/routes/library_search.rs`)**
   - Suche über alle konfigurierten Bibliotheken.
   - Suchergebnis enthält Titel, Autor, Cover, Bibliothek, Verfügbarkeit, Leihstatus und Dateityp.

4. **Zeitschriften-Abonnements (`src/routes/library_subscriptions.rs`)**
   - Benutzer können Magazine abonnieren.
   - Hintergrundjob prüft neue Ausgaben.
   - Neue Ausgaben erscheinen im Dashboard.

5. **Direkter Import in die Bibliothek (`src/import/library_import.rs`)**
   - Ausgeliehene EPUBs automatisch übernehmen.
   - Cover und Metadaten importieren.
   - Lesetracking sofort verfügbar machen.

6. **KOReader-Integration (`src/opds.rs`, `src/kosync.rs`)**
   - Bibliothekstitel in KOReader sichtbar machen.
   - Titel über vorhandenen OPDS-Feed bereitstellen.
   - Fortschritt über KOSync synchronisieren.
   - Bibliotheksquelle als Metadatum speichern.

7. **Dashboard-Erweiterung (`web/js/dashboard.js`)**
   - Widget „Bibliotheken“.
   - Widget „Neue Magazin-Ausgaben“.
   - Widget „Ausleihen laufen bald ab“.

8. **Dokumentation (`SETUP.md`)**
   - Einrichtung von Onleihe-, OverDrive- und OPDS-Konten dokumentieren.
   - Unterstützte KOReader-Versionen dokumentieren.
   - Bekannte Einschränkungen erläutern.

---

Daten müssen Deutsch formattiert sein. Im Dashboard sehe ich das datum als mm/dd/yyyy - es sollte überall dd/mm/yyyy sein.

## 2. Live-Testuser parallel zu Authelia umsetzen

### Ziel

Freunde und Tester sollen die Anwendung über einen eigenen Zugang (`testuser`) mit Live-Daten ausprobieren können, ohne dass ein Authelia-Account benötigt wird oder administrative Bereiche gefährdet sind.

### Rahmenbedingungen & Sicherheit

- Der Zugang darf nur aktiv sein, wenn die neue Umgebungsvariable `TEST_USER_TOKEN` explizit gesetzt ist.
- Der Nutzername für diese Sitzungen lautet fest `testuser` und darf niemals den Rechten von `ADMIN_USER` entsprechen.
- Zugriff auf die öffentliche E-Book-Ablage (`public_drops.rs`) bleibt weiterhin strikt auf `ADMIN_USER` beschränkt.
- Keine neuen externen Cargo-Crates oder Node-Abhängigkeiten einführen.

### Umsetzungsschritte

1. **Konfiguration erweitern (`src/config.rs`)**
   - Optionale Umgebungsvariable `TEST_USER_TOKEN` einlesen (Standard: deaktiviert, wenn leer oder nicht gesetzt).

2. **Login-Endpunkt unter `/api/public/*` anlegen (`src/auth.rs` / `src/main.rs`)**
   - Route `POST /api/public/test-login` bereitstellen.
   - Token im Constant-Time-Vergleich prüfen.
   - Sitzungs-Cookie setzen.
   - Logout-Endpunkt bereitstellen.

3. **Auth-Extractor anpassen (`src/auth.rs`)**
   - Test-Cookie oder `X-Test-Token` prüfen.
   - Benutzerkontext auf `testuser` setzen.
   - Sonst unverändert Authelia verwenden.

4. **Frontend-Login-Maske ergänzen (`web/index.html`, `web/js/public.js`)**
   - Test-Zugang auf der öffentlichen Startseite.
   - Automatische Weiterleitung nach `/app`.
   - Abmelde-Schaltfläche anzeigen.

5. **Optionale Daten-Bereinigung (`src/jobs.rs`)**
   - Testdaten des Benutzers `testuser` optional bereinigen.

6. **Dokumentation & Verifikation (`SETUP.md`)**
   - `TEST_USER_TOKEN` dokumentieren.
   - Reverse-Proxy-Regel dokumentieren.
   - Admin-Schutz verifizieren.

---

## 3. Browser-unabhängigen ISBN-Barcode-Scanner umsetzen

### Ziel

Der Kamera-Scanner (`web/js/scanner.js`) soll EAN-13/ISBN-Barcodes zuverlässig auf allen gängigen Browsern erkennen, ohne externe CDNs oder einen Build-Step zu verwenden.

### Umsetzungsschritte

1. **Feature-Detection beibehalten (`web/js/scanner.js`)**
2. **Lokalen WASM-Fallback integrieren (`web/js/vendor/`)**
3. **Canvas-Scan-Loop für Fallback-Browser (`web/js/scanner.js`)**
4. **UI-Feedback anpassen (`web/js/scanner.js`, `web/index.html`)**
5. **Service Worker & Asset-Embedding aktualisieren (`web/sw.js`, `src/assets.rs`)**
6. **Pflicht-Checks & Test**
