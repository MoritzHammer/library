# Findings aus Produkt-, Code- und Browserreview

Stand: 13.12.2026 (ursprüngliche Prüfung: 10.12.2026). Aufgaben und Abnahmekriterien stehen in [TODO.md](TODO.md).

## Umfang und Einordnung

- Öffentliche Website und nach Anmeldung Dashboard, Statistik, Empfehlungen, Buchdetails und Einstellungen mit Playwright angesehen.
- Desktop und Mobilansicht mit 390 px Breite geprüft. Keine Daten verändert, Anfragen abgesendet, Reservierungen angelegt oder E-Books heruntergeladen.
- Repräsentative Quellcodeprüfung; zentrale Codebefunde im Checkout `5c5f373c4341a42ebcfdf1632194e5f7d9f4709d` erneut abgeglichen, Umsetzungsstand am 13.12.2026 aktualisiert.
- Keine vollständige Sicherheitsprüfung, Lastmessung oder Wiederherstellungsprobe auf der Live-Instanz.
- Bestandszahlen und Pixelwerte sind Momentaufnahmen der Live-Instanz, keine fest einzubauenden Sollwerte.

**Prioritäten:** P1 = Korrektheit und Zuverlässigkeit zuerst; P2 = Bedienung, Wartbarkeit und gezielter Ausbau; P3 = größere optionale Erweiterungen. Die Prioritäten sind keine Sicherheits-Schweregrade.

## Stärken und Leitplanken

Rust/Axum, SQLite/WAL und eingebettete Vanilla-JS-Module passen zum Zielprofil von höchstens fünf Nutzern. Kein Framework- oder Datenbankwechsel ohne belegten Bedarf. Eigenständiges Design, mobile Karten, OPDS/KOSync, öffentliche Wunschlisten und erklärbare Empfehlungen beibehalten.

Bereits vorhanden und nicht als neue Features zu planen: Dublettenprüfung und Merge, Metadatenabgleich pro Buch, Regale und Filter, PWA/Kapitelcache, Scanner, Ausleihen samt ICS, Wiederlesen, Zitate, Jahresziele, Reading DNA, Jahresrückblick sowie Nachtjobs und SQLite-Backups.

## Übersicht

| ID  | Priorität | Befund                                                                                             | Evidenz                                               | Aufgabe  | Status    |
| --- | --------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------- | --------- |
| F01 | P1        | Dashboard verwendet Gesamtzahl für Jahresziel                                                      | Browser und Code                                      | T01      | Erledigt  |
| F02 | P1        | Öffentliche Such-Trefferzahl bleibt unverändert                                                    | Browser und Code                                      | T02      | Erledigt  |
| F03 | P1        | Nachtlauf kann ausfallen und vorzeitig als gelaufen gelten                                         | Codepfad, nicht live provoziert                       | T03      | Erledigt  |
| F04 | P1        | JavaScript-CI prüft nicht alle übergebenen Dateien                                                 | Workflow und Node-Verhalten                           | T04      | Erledigt  |
| F05 | P1        | Import kann bei Teilfehlern Datensätze/Dateien zurücklassen                                        | Codepfad, nicht live provoziert                       | T05      | Erledigt  |
| F06 | P1        | Vorhandene DB-Backups belegen keine vollständige Wiederherstellbarkeit                             | Code, Tests und Betriebsdokumentation                 | T06      | Erledigt  |
| F07 | P1        | Reader koppelt Abruf an unbestätigte Fortschrittsspeicherung                                       | Codepfad, nicht offline reproduziert                  | T07      | Erledigt  |
| F08 | P2        | Mobile Bestandsuche liegt hinter langer Wunschliste                                                | Browsermessung                                        | T08      | Erledigt  |
| F09 | P2        | Reihenempfehlung berücksichtigt Bandreihenfolge nicht                                              | Browser und Code                                      | T09      | Erledigt  |
| F10 | P2        | Platzhalter und auffällige Metadaten beeinträchtigen Folgefunktionen                               | Browserbeobachtung                                    | T10      | Offen     |
| F11 | P2        | Große Frontend-Zentrale und vollständiges Nachladen erschweren Wachstum                            | Code; keine Lastmessung                               | T11, T12 | Offen     |
| F12 | P2        | Öffentliche Buchlinks haben generische Vorschau-Metadaten                                          | Browser                                               | T13      | Offen     |
| F13 | P2        | Cloudflare-Skripte werden durch die aktive CSP blockiert                                           | Browserkonsole; Ursache nicht abschließend zugeordnet | T14      | Offen     |
| F14 | P2        | Architektur- und Betriebsdokumentation weichen vom Implementierungsstand ab                        | Dokumentationsabgleich                                | T15      | Erledigt  |
| F15 | P2        | Datenfelder haben eine falsche Formattierung. Das muss nach deutschen standards formattiert werden | Dokumentationsabgleich                                | T20      | Teilweise |
| F16 | P1        | Offene öffentliche Ablage und Anna's-Archive-Anbindung bergen ein Urheberrechtsrisiko              | Code und Konfiguration; keine juristische Prüfung     | T31      | Offen     |
| F17 | P2        | Testabdeckung steht in keinem Verhältnis zum Funktionsumfang                                       | Code                                                  | T32      | Teilweise |
| F18 | P2        | Rohbilder unter `web/icons/new/` werden ins Binary eingebettet und öffentlich ausgeliefert         | Code und Repository                                   | T33, T30 | Erledigt  |
| F19 | P2        | Jeder angemeldete Nutzer kann jedes Buch ändern, zusammenführen und löschen                        | Code; Absicht nicht geklärt                           | T34, T36 | Erledigt  |
| F20 | P3        | Sehr große Direkt-Commits auf `main` ohne Review-Schritt, Deployment über `latest`                 | Git-Verlauf und Compose                               | T35      | Teilweise |


## Details und erwartetes Ergebnis

### F01: Jahresziel im Dashboard

Das Dashboard zeigte für 2026 `124 / 44`, die Statistik `46 / 44`. Die 124 sind die insgesamt gelesenen Bücher. [dashboard.js](web/js/dashboard.js) verwendet `totals.read_books`; die Statistik nutzt korrekt `period_books_read` aus [stats.rs](src/stats.rs).

**Erwartung:** Dashboard und Statistik berechnen dasselbe Ziel für denselben Zeitraum. Tests benötigen Bücher aus mindestens zwei Jahren.

### F02: Trefferzahl der öffentlichen Suche

Eine Suche ohne Treffer zeigte weiterhin `316 von 316`, während das Raster bereits den Leerzustand anzeigte. Der Input-Handler in [public.js](web/js/public.js) aktualisiert nur das Raster, nicht den Zähler.

**Erwartung:** Suche, Besitzfilter und Sortierung halten Raster, Trefferzahl und Leerzustand gemeinsam konsistent.

### F03: Fälligkeit und Erfolg des Nachtlaufs

Der Scheduler in [jobs.rs](src/jobs.rs) startet nur bis 15 Minuten nach der Sollzeit. Längere Downtime kann den Tageslauf verhindern. `nightly_last_run_date` wird vor `run_nightly_cycle` gesetzt; ein Fehler kann damit weitere Versuche am selben Tag verhindern.

**Erwartung:** Fällige Läufe nachholen, letzten Versuch und letzten Erfolg trennen, Fehler sichtbar machen und Wiederholungen begrenzen. Keine mehrfachen parallelen oder doppelten Tagesläufe.

### F04: Unvollständiger JavaScript-Syntaxcheck

[docker.yml](.github/workflows/docker.yml) führt `node --check web/sw.js web/js/*.js` aus. Node behandelt weitere Argumente nicht als zusätzliche Prüfdateien. Ein grüner Schritt belegt damit nicht die Syntax aller Anwendungsmodule. Das Aufrufmuster steht ebenfalls in [AGENTS.md](AGENTS.md) und [ARCHITECTURE.md](docs/ARCHITECTURE.md).

**Erwartung:** Jede Datei einzeln prüfen und einen Fehler in einem beliebigen Modul zuverlässig erkennen. Kleine Browser-Smoke-Tests ergänzen, ohne einen Frontend-Buildstep einzuführen.

### F05: Import über Dateisystem- und DB-Grenzen

[ingest.rs](src/ingest.rs) committed ein neues Buch vor der Dateiverschiebung und legt den Dateidatensatz erst danach an. Die äußere Fehlerbehandlung entfernt nur den ursprünglichen temporären Pfad.

**Erwartung:** Staging oder kompensierendes Aufräumen für Teilfehler. Bereits vorhandene Bücher und Dateien dürfen dabei nicht gelöscht werden. Fehler an Dateibewegung und DB-Insert gezielt testen.

### F06: Gesamtbackup und Restore

`VACUUM INTO` in [jobs.rs](src/jobs.rs) sichert SQLite, nicht automatisch Bücher und Cover. Die Sicherung liegt unter dem Datenverzeichnis. Vorhandene Tests prüfen Backup-Dateien, nicht die vollständige Wiederherstellung. [SETUP.md](SETUP.md) beschreibt zusätzlich ein Volume-Archiv ohne abgesicherten konsistenten DB-Snapshot oder vorgeschalteten Stopp.

**Erwartung:** Konsistentes Gesamtbackup einschließlich Medien, dokumentierte externe Kopie und überprüfbarer Restore in ein leeres Ziel. JSON-Export als Katalogexport vom Systembackup abgrenzen.

### F07: Reader-Fortschritt und Offline-Cache

Der Kapitelabruf in [extra.rs](src/api/extra.rs) speichert Fortschritt und ignoriert Speicherfehler. [reader.js](web/js/reader.js) ruft nach erfolgreichem Abruf trotzdem `onProgressSaved` auf. Ein Cache-Treffer aus [sw.js](web/sw.js) kann den Server-Schreibschritt umgehen.

**Erwartung:** Lesenden Abruf und explizites Fortschrittsupdate trennen. Nur bestätigte Speicherung als synchronisiert anzeigen; ausstehende Offline-Änderungen persistent vormerken.

### F08: Zugang zum öffentlichen Bestand auf Mobilgeräten

Bei 390 px Breite begann die Bestandssektion mit Suche erst nach ungefähr 8.200 px. Davor standen alle 36 Wünsche. Die gesamte Profilseite war ungefähr 66.000 px lang. In den geprüften Ansichten gab es keinen horizontalen Seitenüberlauf; Cover sind bereits lazy geladen und dimensioniert.

**Erwartung:** Direkter Zugang zu Bestand, Wunschliste und aktueller Lektüre sowie begrenzte initiale Kartenmenge. Keine pauschale Performancebehauptung aus der Seitenhöhe ableiten.

### F09: Reihenbonus ohne nächsten Band

Die Empfehlungen zeigten `Children of Dune` vor `Dune Messiah`. [discover.rs](src/discover.rs) lädt für die Empfehlung keinen `series_index` und vergibt einen allgemeinen Bonus für ungelesene Bücher einer begonnenen Reihe.

**Erwartung:** Den nächsten ungelesenen bekannten Band bevorzugen; unbekannte Bandnummern kenntlich behandeln. Perspektivisch Übersetzungen demselben Werk zuordnen, ohne Ausgaben zu löschen.

### F10: Metadatenqualität als eigener Arbeitsvorrat

Im Bestand waren Platzhaltertitel wie `index`, unbekannte Autoren und auffällige Seitenzahlen wie `1` sichtbar. Das beweist nicht bei jedem Buch einen Fehler, rechtfertigt aber prüfbare Hinweise. Manuelle Metadatenkorrektur und Dublettenprüfung existieren bereits.

**Erwartung:** Qualitätsinbox mit nachvollziehbaren Regeln und einzeln bestätigten Korrekturen. Herkunft pro Feld und Schutz manueller Änderungen ausbauen, keine automatische Massenüberschreibung.

### F11: Frontend-Wachstum und Datenmenge

[app.js](web/js/app.js) umfasst über 5.000 Zeilen und bündelt Router, Details und Verwaltungsabläufe. `refreshLibrary` lädt Bücher, Regale und Zitate vollständig; [books.rs](src/books.rs) liefert eine vollständige Liste.

**Erwartung:** Bestehende Modulstruktur behutsam ausbauen. Erst mit realistischen Kataloggrößen messen, dann gezielt serverseitige Filter, Pagination oder inkrementelle Updates einführen. Nutzerzahl ist kein Ersatz für Kataloggröße.

### F12: Teilbare öffentliche Buchlinks

Die geprüfte öffentliche Buchseite hatte denselben generischen Dokumenttitel und dieselbe Beschreibung wie die Startseite; buchbezogene Open-Graph-Metadaten und Canonical-Link fehlten.

**Erwartung:** Buchspezifische Linkvorschau auch für Clients ohne JavaScript-Ausführung, ausschließlich für öffentlich freigegebene Inhalte.

### F13: CSP-Konflikt im Deployment

Die Browserkonsole meldete blockierte Cloudflare-Beacon- und Inline-Skripte unter `script-src 'self'`. Die geprüften Hauptfunktionen blieben bedienbar. Ob die Einbindung aus Anwendung oder vorgeschaltetem Deployment stammt, wurde nicht abschließend geklärt.

**Erwartung:** Unnötige Injektion entfernen oder notwendige Einbindung gezielt kompatibel konfigurieren. CSP nicht pauschal durch `unsafe-inline` oder breite Freigaben abschwächen.

### F14: Dokumentationsdrift

[README.md](README.md) nennt elf, [ARCHITECTURE.md](docs/ARCHITECTURE.md) vierzehn Migrationen; im geprüften Stand existieren fünfzehn. Die Architektur empfiehlt SQLite-Backups als künftigen Ausbau, obwohl sie implementiert sind.

# Security Findings: Library

Datum: 10.12.2026

## Prüfungsumfang

Lesende Prüfung von Quellcode und mitgelieferter Deployment-Konfiguration.
Keine Angriffe auf die Live-Instanz, keine Änderungen und kein Zugriff auf Secrets.
Der Sichtbarkeitsfehler wurde mit synthetischen In-Memory-Testdaten reproduziert.

Nicht verifiziert: produktive Firewall-/Proxy-/Authelia-Konfiguration,
Übereinstimmung des Deployments mit dem geprüften Quellstand,
aktuelle Dependency-Advisories und Verhalten unter Last.

## Übersicht

| # | Severity | File | Lines | Vulnerability | Confidence | Status |
|---|----------|------|-------|---------------|------------|--------|
| 1 | 🟠 HIGH | src/reader.rs; src/api/extra.rs | 333; 190 | Aktive EPUB-Assets unter dem App-Origin | 10/10 | Behoben |
| 2 | 🟠 HIGH | src/auth.rs; src/config.rs; docker-compose.yml | 44; 71; 25 | Bedingter Auth-Bypass bei direktem Backend-Zugriff | 10/10* | Behoben (Code & Default-Compose; produktive Proxy-Prüfung bleibt Betriebsaufgabe) |
| 3 | 🟡 MEDIUM | src/public.rs; src/books.rs | 120; 673 | Private Buchmetadaten über anderes öffentliches Profil sichtbar | 10/10 | Behoben (T36 & T13) |
| 4 | 🟡 MEDIUM | src/net.rs; src/state.rs | 14; 127 | Redirects umgehen initialen SSRF-Schutz | 9/10 | Behoben |
| 5 | 🟡 MEDIUM | src/providers/annas.rs | 139 | Automatisch ermittelte Mirror-Hosts erhalten Mitgliedsschlüssel | 9/10 | Behoben |

*Konfidenz bezieht sich auf den beschriebenen Konfigurationsfall.
Eine entsprechende Erreichbarkeit des produktiven Backends wurde nicht nachgewiesen.

## SEC-01: Aktive EPUB-Inhalte unter dem App-Origin

**Schweregrad:** HIGH

**Problem:** EPUB-ZIP-Einträge werden über den Asset-Endpunkt unverändert
mit einem aus dem Dateinamen bestimmten MIME-Typ ausgeliefert.
HTML und JavaScript sind nicht ausreichend ausgeschlossen oder isoliert.
Die CSP mit `script-src 'self'` verhindert diesen Same-Origin-Fall nicht.

**Voraussetzung:** Ein manipuliertes EPUB gelangt in die Bibliothek und ein
angemeldeter Nutzer öffnet einen entsprechenden Asset-Link.

**Auswirkung:** JavaScript kann im Sitzungskontext private APIs lesen oder
Änderungen ausführen. Beim Admin können auch administrative Funktionen
betroffen sein. HttpOnly-Cookies verhindern solche API-Aufrufe nicht.

**Maßnahmen:**
- [x] Asset-Typen auf benötigte und validierte sichere Inhalte beschränken. (`validate_asset` in `src/reader.rs` mit strikter Allowlist & Magic-Byte-Prüfung)
- [x] HTML, XHTML, JavaScript und aktive SVG-Inhalte nicht unverändert ausliefern. (Abgelehnt mit 403; `reader_asset` setzt `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` und `Cache-Control: private, max-age=3600`)
- [x] Falls Originaldokumente nötig sind: getrennten Origin oder geeignete Sandbox nutzen. (Nur passive Bilder/Schriften erlaubt + Sandbox-CSP)
- [x] Tests für aktive Inhalte und direkte Asset-Aufrufe ergänzen. (`reader::tests::validate_asset_*`, `load_asset_enforces_validation_on_epub_archive`)

## SEC-02: Bedingter Authelia-Bypass durch direkten Backend-Zugriff

**Schweregrad:** HIGH, abhängig vom Deployment

**Problem:** Die Anwendung vertraut `Remote-User` aus erlaubten Quellnetzen.
Die Beispielkonfiguration veröffentlicht den Backend-Port und vertraut
breiten privaten Netzen. Bei leerer Vertrauensliste entfällt die Quellprüfung.

**Voraussetzung:** Ein Client erreicht das Backend direkt aus einem vertrauten
Quellbereich, ohne den authentifizierenden Reverse Proxy zu durchlaufen.

**Auswirkung:** Eine fremde Identität kann vorgegeben werden, gegebenenfalls
die des Admins. Authelia und dessen 2FA greifen bei diesem Weg nicht.

**Maßnahmen:**
- [ ] Tatsächliche Backend-Erreichbarkeit aus Internet, LAN und Containern prüfen. (Betriebsaufgabe am Host)
- [x] Backend nur über ein dediziertes Proxy-Netz oder Loopback erreichbar machen. (`docker-compose.yml` bindet standardmäßig `${LIBRARY_BIND_ADDR:-127.0.0.1}:${LIBRARY_PORT:-8085}:8080`)
- [x] `TRUSTED_PROXIES` auf den tatsächlichen Proxy begrenzen. (`docker-compose.yml` Standard auf `127.0.0.1/32` verengt, Warnung bei `/0` in `src/config.rs`)
- [x] Im Authelia-Modus leere Vertrauenskonfiguration ablehnen. (`Config::validate()` + Fail-Closed in `src/auth.rs` + Tests)
- [ ] Identitätsheader am Proxy zuverlässig überschreiben bzw. entfernen. (In `deploy/nginx-authelia.conf` & `SETUP.md` dokumentiert, am Produktiv-Proxy prüfen)

## SEC-03: Privat-Markierung greift nicht profilübergreifend

**Schweregrad:** MEDIUM

**Problem:** Dateien gehören zum globalen Bestand, Privat-Markierungen werden
jedoch nur für den jeweils betrachteten Nutzer ausgewertet. Ein bei Nutzer A
privates digitales Buch kann dadurch im öffentlichen Profil von B erscheinen.

**Voraussetzung:** Ein weiteres öffentliches Profil ohne entsprechende
Privat-Markierung existiert.

**Auswirkung:** Anonyme Offenlegung von Titel, Autor, Buch-ID und weiteren
öffentlichen Metadaten. Kein Nachweis eines anonymen Buchdatei-Downloads.

**Maßnahmen:**
- [x] Veröffentlichungen an eine ausdrückliche Nutzer-Buch-Zuordnung binden. (T36: `visibility::own` in `partition_user_catalog`)
- [x] Bedeutung von „privat“ zentral und eindeutig festlegen. (`src/visibility.rs` & `src/public.rs`)
- [x] Sichtbarkeit für Listen, Details und Cover konsistent prüfen. (T13: `load_public_book_detail` & gehärtetes `get_public_cover` mit `b.added_by = u.id`)
- [ ] Ungenutzte Standardprofile nicht automatisch veröffentlichen. (Bestands-Defaults in Migrationen 0004/0005 bleiben kompatibel)
- [x] Regressionstest mit mindestens zwei Benutzern ergänzen. (`public::tests::public_cover_does_not_leak_other_users_book_files`, `public_book_page_hides_private_unshared_and_cross_user_books`, `api::visibility_tests`)

## SEC-04: SSRF über Redirect-Ziele

**Schweregrad:** MEDIUM

**Problem:** Die ursprüngliche URL wird einschließlich DNS-Auflösung geprüft.
Bei Weiterleitungen werden Domainnamen nicht gleichwertig geprüft.
Dadurch können sie auf interne Adressen auflösen.

**Voraussetzung:** Eine abgerufene externe URL oder deren Redirect wird
kontrolliert. Ein Abruf kann beispielsweise über Cover oder Feeds erfolgen;
bei öffentlichen Vorschlägen ist ein späteres Annehmen durch einen Nutzer nötig.

**Auswirkung:** Serverseitige HTTP-Anfragen auf intern erreichbare Dienste.
Ob Antworten auslesbar sind, hängt vom Abrufpfad und Antwortformat ab.

**Maßnahmen:**
- [x] Jeden Redirect vollständig prüfen oder automatische Redirects deaktivieren. (`validate_redirect_url` & `redirect_policy` in `src/net.rs` mit Fehlerabbruch statt `stop()`)
- [x] Verbotene Adressen beim tatsächlichen Verbindungsaufbau ausschließen. (`PublicDnsResolver` an `AppState::http` gegen DNS-Rebinding & vollständige IPv4/IPv6-Sperrlisten in `is_public`)
- [ ] Ausgehende Zugriffe auf interne Netze zusätzlich begrenzen. (Optionale Container-/Firewall-Härtung im Deployment)
- [x] Tests für Redirect-Ketten und interne DNS-Ziele ergänzen. (`net::tests::*`)

Nur RSS zu entfernen behebt nicht alle betroffenen Abrufpfade.

## SEC-05: Mitgliedsschlüssel an automatisch entdeckte Mirrors

**Schweregrad:** MEDIUM

**Problem:** Öffentlich bearbeitbare Wikipedia-Inhalte beeinflussen die
Mirror-Auswahl. Syntaktisch passende Domains können anschließend den
konfigurierten Anna’s-Archive-Mitgliedsschlüssel erhalten.

**Voraussetzung:** Ein Angreifer beeinflusst die ausgewertete Mirror-Liste,
kontrolliert einen akzeptierten Host und ein authentifizierter Abruf wird ausgelöst.

**Auswirkung:** Offenlegung und möglicher Missbrauch des Mitgliedsschlüssels.

**Maßnahmen:**
- [x] Secrets ausschließlich an eine administrativ festgelegte Host-Allowlist senden. (`configured_member_base` & `matches_configured_member_host` in `src/providers/annas.rs`)
- [x] Automatisch entdeckte Mirrors nur ohne Zugangsdaten verwenden.
- [x] Explizite Konfiguration für authentifizierte Zugriffe verbindlich machen. (`ANNAS_ENABLED=true` + explizite `https://` `ANNAS_BASE_URL` erforderlich)
- [x] Redirects dürfen Secrets nicht an andere Hosts weitergeben. (`build_member_http_client` mit `Policy::none()` + `redact_secret` für Fehler/Logs + Tests)

## Ergänzende Betriebsprüfungen

- [x] Öffentliche Downloads bewusst freigeben, sonst PIN oder Authentifizierung nutzen. (T31)
- [ ] Persönliche OPDS-/KOReader-Tokens verwenden und bei Offenlegung rotieren.
- [ ] Private Antworten nicht in gemeinsamem Proxy-/CDN-Cache speichern.
- [x] `Cache-Control: public` am geschützten EPUB-Asset-Endpunkt überprüfen. (Auf `Cache-Control: private, max-age=3600` umgestellt, SEC-01)
- [ ] Authelia-Cookies und CSRF-Schutz schreibender Endpunkte prüfen.
- [ ] Upload-, Entpack-, Verarbeitungs- und Ratenlimits überprüfen.
- [ ] Wiederkehrenden Dependency-Advisory- und Container-Scan ergänzen.

## Reihenfolge

1. Backend-Abschottung und Proxy-Vertrauen sofort verifizieren.
2. EPUB-Auslieferung und öffentliche Sichtbarkeitslogik korrigieren.
3. SSRF-Schutz und Secret-Empfänger absichern.
4. Betriebsprüfungen und automatisierte Regressionstests vervollständigen.


**Erwartung:** Ist-Zustand, Betriebsanleitung und geplante Erweiterungen sauber trennen. Keine gemessenen Ressourcenwerte oder vollständige Wiederherstellbarkeit ohne Verifikation behaupten.

### F16: Öffentliche Ablage und Anna's Archive

Die öffentliche E-Book-Ablage (`/api/public/drops`, Einzel- und ZIP-Download in [public_drops.rs](src/public_drops.rs)) ist ohne `PUBLIC_DROPS_PIN` für anonyme Besucher offen. [.env.example](.env.example) und [docker-compose.yml](docker-compose.yml) lassen den PIN standardmäßig leer. Zusätzlich sucht und importiert die App Dateien aus Anna's Archive ([annas.rs](src/providers/annas.rs), [search.rs](src/api/search.rs)), auch über Nachtjobs in [jobs.rs](src/jobs.rs). Zusammen ergibt das einen dokumentierten Ablauf, in dem Dateien ungeklärter Rechtelage anonym abrufbar werden können. Das Repository selbst ist öffentlich.

Es handelt sich um eine rechtliche Einordnung, nicht um eine technische Schwachstelle; eine juristische Prüfung hat nicht stattgefunden. SEC-05 betrifft nur den Mitgliedsschlüssel, die Betriebsprüfung „Öffentliche Downloads bewusst freigeben“ nur die Konfiguration.

**Erwartung:** Öffentliche Downloads nur mit PIN oder Anmeldung; ein Betrieb ohne PIN erfordert eine ausdrückliche Freigabe-Einstellung statt eines leeren Standardwerts. Anna's-Archive-Funktionen standardmäßig deaktiviert und in README und SETUP zurückhaltend beschrieben.

**Offene Frage:** Welche Inhalte über die Ablage rechtlich zulässig bereitgestellt werden dürfen, klärt der Betreiber.

### F17: Testabdeckung

Der geprüfte Stand enthält 39 Rust-Testfunktionen (`#[test]`, `#[tokio::test]`) in 19 Modulen bei rund 36.000 Zeilen Rust, JavaScript, CSS und SQL. Die HTTP-Handler unter `src/api/` und [auth.rs](src/auth.rs) haben keine eigenen Tests; Frontend-Tests fehlen (siehe T04). Mehrere P1-Befunde (F03, F05, F07) und SEC-02/SEC-03 liegen genau in ungetesteten Fehler- und Berechtigungspfaden. Die Codebasis entstand im Wesentlichen zwischen dem 06.12. und 10.12.2026; die Tests haben mit diesem Tempo nicht Schritt gehalten.

**Stand 13.12.2026:** Inzwischen sind 79 Rust-Tests und 54 Playwright-E2E-Tests (inkl. `src/api/visibility_tests.rs`, `src/api/audit_tests.rs`, `tests/e2e/isolation.multiuser.mjs` und Fehlerpfaden für T03/T05/T07) vorhanden. Direkte Unit-Tests für `src/auth.rs` fehlen noch (siehe T32).

**Erwartung:** Tests risikogeleitet ergänzen, zuerst für Authentifizierung und Proxy-Vertrauen, Rollen (F19), Sichtbarkeit über mehrere Nutzer, Import-Teilfehler und Nachtlauf. Keine Abdeckungsquote als Selbstzweck; neue Features nur zusammen mit Tests für ihre Fehlerpfade.

### F18: Rohbilder im ausgelieferten Binary

Unter `web/icons/new/` liegen zwei generierte PNG-Rohbilder (zusammen etwa 6,9 MB), drei SVG-Entwürfe mit Dateinamen wie `gemini-svg(1).svg` und `icons.txt` mit dem Inhalt `create folder`. [assets.rs](src/assets.rs) bettet den gesamten Ordner `web/` per `rust-embed` ein; der Router in [main.rs](src/main.rs) liefert ihn als Fallback ohne Anmeldung aus. Die Rohdateien vergrößern damit Binary und Image und sind öffentlich abrufbar. T30 sieht die neuen Icons bewusst vor; das Problem sind die unbearbeiteten Quelldateien im Auslieferungsordner.

**Erwartung:** Quell- und Entwurfsdateien außerhalb von `web/` ablegen (zum Beispiel `design/icons/`); unter `web/icons/` nur optimierte, tatsächlich referenzierte Dateien. Dateinamen in `kebab-case` ohne Leer- und Sonderzeichen.

### F19: Berechtigungen für Bestandsänderungen

`update`, `delete_one`, `delete_file` und die Sammelaktion `delete` in `bulk_action` ([books.rs](src/api/books.rs)) sowie `merge_duplicates` ([extra.rs](src/api/extra.rs)) prüfen keine Rolle. Bücher und Dateien gehören zum globalen Bestand (siehe SEC-03). Jeder angemeldete Nutzer kann daher Bücher anderer Nutzer samt Dateien ändern, zusammenführen oder endgültig löschen. `require_admin` wird nur in [jobs.rs](src/jobs.rs) und [public_drops.rs](src/public_drops.rs) verwendet. Für eine Familienbibliothek kann das gewollt sein; eine dokumentierte Entscheidung dazu fehlt.

**Stand 13.12.2026:** Entschieden und umgesetzt in T34/T36 (`visibility::ensure_owner` + `audit_log`).

**Erwartung:** Rollenmodell ausdrücklich festlegen. Falls nicht alle Nutzer gleichberechtigt sein sollen: Löschen und Zusammenführen an Admin oder hinzufügenden Nutzer binden. In jedem Fall Löschungen protokollieren und mit T24 wiederherstellbar machen; Regressionstest mit mindestens zwei Nutzern.

### F20: Änderungs- und Auslieferungsprozess

Der Verlauf enthält 48 Commits ohne Merge-Commits; Änderungen gehen direkt auf `main`. Nach dem Initial-Commit fügen einzelne Commits 3.000 bis 4.000 Zeilen auf einmal hinzu (`b1c00aa`, `5074a05`) und bündeln dabei mehrere unabhängige Features, etwa Nachtjob-Queue, Anna's-API, Backups und UI-Umbau in einem Commit. Jeder Push auf `main` baut und veröffentlicht `ghcr.io/moritzhammer/library:latest` ([docker.yml](.github/workflows/docker.yml)); [docker-compose.yml](docker-compose.yml) nutzt `latest` mit `pull_policy: always`. Damit kommt jeder Stand von `main` beim nächsten Neustart oder Stack-Update ungeprüft in Produktion, obwohl `wud.watch=false` unkontrollierte Updates gerade vermeiden soll.

**Stand 13.12.2026:** `.github/workflows/docker.yml` veröffentlicht Images inzwischen nur noch bei GitHub-Releases (`vX.Y.Z`) oder manuellem Start (`sha-<commit>`), nicht mehr bei jedem Push auf `main`. Update- und Rollback-Ablauf stehen in `SETUP.md` (Abschnitt 7); Branch-Schutz auf `main` und Standard-Tag in `docker-compose.yml` sind noch offen (T35).

**Erwartung:** Kleine, thematisch getrennte Commits; Änderungen über Branch und Pull Request mit grüner CI. Versionierte Image-Tags veröffentlichen und im Compose einen festen Tag oder Digest verwenden; Updates bewusst nach Backup (T06) einspielen.

**Erwartung:** Ist-Zustand, Betriebsanleitung und geplante Erweiterungen sauber trennen. Keine gemessenen Ressourcenwerte oder vollständige Wiederherstellbarkeit ohne Verifikation behaupten.

## Stand: 13.12.2026 (Tiefen-Audit aus 3 unabhängigen Reviews)

Konsolidierte und deduplizierte Befunde aus drei unabhängigen Prüfungen (Sicherheit & Betrieb, Architektur & Ressourcen, UX & Funktionen) sowie dem GitHub-Actions-Hinweis zur Node-20-Abkündigung. Alle früheren Befunde (`F01` bis `F20`, `SEC-01` bis `SEC-05`) bleiben unverändert bestehen.

### Übersicht (Tiefen-Audit 13.12.2026)

| ID | Priorität / Schwere | Befund | Betroffene Bereiche | Aufgabe | Status |
| --- | --- | --- | --- | --- | --- |
| SEC-06 | P1 / CRITICAL | Standard-Bindung `0.0.0.0:8085` und breite `TRUSTED_PROXIES` weichen von Proxy-Doku ab | `docker-compose.yml`, `.env.example`, `SETUP.md` | T40 | Offen |
| SEC-07 | P1 / HIGH | Fehlende Zugriffsprüfungen (IDOR) in `assign_series`, `backfill_covers`, `POST /api/activity`, `enqueue_job_db` und `/api/inbox/scan` | `src/api/books.rs`, `src/covers.rs`, `src/activity.rs`, `src/jobs.rs`, `src/ingest.rs` | T41 | Offen |
| SEC-08 | P1 / HIGH | Multi-User-Impersonation und Nutzeranlage über globale Legacy-Tokens (`OPDS_TOKEN` / `KOREADER_SYNC_KEY`) | `src/koreader.rs`, `src/opds.rs` | T42 | Offen |
| SEC-09 | P1 / HIGH | Public Drops: fehlendes Rate-Limit vor PIN-Prüfung, `X-Forwarded-For`-Spoofing, `?pin=`-URLs und RAM-OOM | `src/public_drops.rs`, `deploy/nginx-authelia.conf`, `web/js/api.js` | T43 | Offen |
| SEC-10 | P2 / HIGH | EPUB-Reader HTML-Sanitizer umgehbar und ungeschützte `innerHTML`-Injektion ins App-DOM | `src/reader.rs`, `web/js/reader.js` | T47 | Offen |
| SEC-11 | P2 / MEDIUM | Circle-Datenschutzlecks (`lent_to`, `catalog_mode = 'private'`) und unbegrenzte SSE-Verbindungen ohne Session-Revalidierung | `src/circle.rs`, `src/api/circle.rs` | T48 | Offen |
| SEC-12 | P2 / MEDIUM | `X-Forwarded-Host`-Poisoning, fehlendes Reservierungs-Rate-Limit und unbegrenztes `suggestion_limiter`-Wachstum | `src/public.rs`, `src/state.rs` | T49 | Offen |
| SEC-13 | P2 / MEDIUM | Fehlende CSRF-Prüfung (`Origin` / `Sec-Fetch-Site`) auf schreibenden `/api/*`-Routen | `src/api/mod.rs` | T49 | Offen |
| F21 | P1 / MEDIUM | Service Worker cached geschützte Binaries/SSR-Seiten ohne Nutzerisolation; Dashboard und `#/circle` offline fehlerhaft | `web/sw.js`, `web/js/dashboard.js`, `web/js/circle.js` | T44 | Offen |
| F22 | P1 / HIGH | Fehlende Atomarität, Dateileichen und Datenverlust-Risiko in `merge_books`, `clone_book` und Importen | `src/books.rs`, `src/circle.rs`, `src/api/search.rs`, `src/quotes.rs` | T45 | Offen |
| F23 | P1 / HIGH | Mobile 6-Tab-Bottom-Nav bricht im 5er-Grid um; undefinierte CSS-Variablen und fehlende UI-Klassen | `web/css/style.css`, `web/js/app.js`, `web/js/circle.js`, `web/js/modals.js` | T46 | Offen |
| F24 | P2 / HIGH | Browser-EPUB-Reader ohne „Weiterlesen“, Kapitel-Scroll-Position, Vollbild, saubere Tastatur- und Listener-Steuerung | `web/js/reader.js`, `web/js/dashboard.js` | T47 | Offen |
| F25 | P2 / HIGH | Widersprüchliche Sharing-UI (`books.shared` vs. `#/circle`), 403-Buttons auf fremden Büchern und Lücken in der Circle-UX | `web/js/book-detail.js`, `web/js/circle.js`, `web/js/tools.js` | T48 | Offen |
| F26 | P2 / HIGH | Barrierefreiheitslücken (`hidden` File-Inputs, verschachtelte Buttons, Modal-`inert`) und Mobile-Layout-Brüche | `web/js/ui.js`, `web/js/app.js`, `web/js/book-detail.js`, `web/js/add-book.js`, `web/js/quotes.js`, `web/js/modals.js`, `web/css/style.css` | T50 | Offen |
| F27 | P2 / HIGH | N+1-Queries, `SUMMARY_SELECT`-Subqueries, `O(N^2)`-Dublettensuche, fehlende SQLite-Indizes und synchrones Cover-Backfill | `src/books.rs`, `src/public.rs`, `src/circle.rs`, `src/covers.rs`, `migrations/` | T51 | Offen |
| F28 | P2 / HIGH | Aggressives `refreshLibrary()`-Voll-Nachladen und Frontend-Race-Conditions in Detailansicht, Circle-SSE und Modals | `web/js/app.js`, `web/js/book-detail.js`, `web/js/circle.js`, `web/js/reader.js`, `web/js/modals.js` | T52 | Offen |
| F29 | P2 / HIGH | Übergroße Backend-Monolithen und unvollständiger Frontend-Schnitt mit 6-fach duplizierten UI-Helfern | `src/books.rs`, `src/circle.rs`, `src/public.rs`, `src/jobs.rs`, `web/js/app.js`, `web/js/ui.js` | T53 | Offen |
| F30 | P3 / LOW | GitHub Actions Node-20-Abkündigung (`v4`), fehlendes `--locked`, Nginx-`resolver` und fehlendes Container-Hardening | `.github/workflows/docker.yml`, `Dockerfile`, `deploy/nginx-authelia.conf`, `docker-compose.yml` | T54 | Offen |
| F31 | P3 / LOW | Uneinheitliche deutsche Begriffe, englischer Debug-Footer, fehlende Zitat-Bearbeitung und Leihstatus-Prüfung | `web/index.html`, `web/js/quotes.js`, `web/js/circle.js`, `web/js/app.js` | T55 | Offen |

### SEC-06: Standard-Bindung `0.0.0.0:8085` und breite `TRUSTED_PROXIES` vs. Dokumentation

**Schweregrad:** CRITICAL (konfigurationsabhängig)

[docker-compose.yml](docker-compose.yml) (Zeilen 25 und 40) sowie [.env.example](.env.example) (Zeile 13) binden standardmäßig auf `0.0.0.0:8085` und erlauben breite private Netzbereiche in `TRUSTED_PROXIES`. Dies widerspricht den Erwartungen aus `SEC-02` und Teilen von [SETUP.md](SETUP.md). Da `0.0.0.0` bewusst für externe Reverse Proxys und Portainer-Setups vorgesehen wurde, entsteht ohne klare Netztrennung das Risiko von Header-Spoofing aus demselben Host- oder Container-Netz.

**Erwartung:** `docker-compose.yml`, `.env.example` und `SETUP.md` konsistent abgleichen: dediziertes Proxy-Netz oder Einschränkung auf die konkrete Proxy-IP (`/32`) klar als Standardempfehlung dokumentieren und Port-Freigaben auf Host-Ebene absichern.

### SEC-07: Fehlende Zugriffsprüfungen (IDOR) bei Reihen, Cover-Backfill, Leselogs, Jobs und Inbox

**Schweregrad:** HIGH

Mehrere schreibende oder ressourcenintensive Endpunkte prüfen die Berechtigung auf Buch- oder Nutzerebene unvollständig:
- `assign_series` ([src/api/books.rs](src/api/books.rs), Zeilen 858-900) ändert Bücher ohne `visibility::ensure_owner`.
- `backfill_covers` ([src/api/books.rs](src/api/books.rs), Zeilen 835-839; [src/covers.rs](src/covers.rs), Zeilen 246-283) läuft global über alle Nutzer statt nutzerbezogen oder nur für Admins.
- `POST /api/activity` ([src/activity.rs](src/activity.rs), Zeilen 146-267) prüft kein `visibility::ensure_accessible` auf `book_id` und erlaubt dadurch IDOR sowie das Auslesen fremder Buchtitel.
- `enqueue_job_db` ([src/jobs.rs](src/jobs.rs), Zeilen 537-555) prüft kein `ensure_accessible` auf übergebene `book_id`-Referenzen.
- `POST /api/inbox/scan` nutzt eine globale `/data/inbox` für jeden angemeldeten Nutzer statt eines Admin- oder nutzergetrennten Ordners.

**Erwartung:** Durchgängige Prüfung über `ensure_owner` bzw. `ensure_accessible` in allen genannten Pfaden; Cover-Backfill und globalen Inbox-Scan auf Admin beschränken oder strikt pro Nutzer trennen.

### SEC-08: Multi-User-Impersonation über globale Legacy-Tokens (`OPDS_TOKEN` / `KOREADER_SYNC_KEY`)

**Schweregrad:** HIGH

[src/koreader.rs](src/koreader.rs) (Zeilen 108-161) und [src/opds.rs](src/opds.rs) (Zeilen 136-217) akzeptieren neben persönlichen Nutzer-Tokens weiterhin globale Legacy-Schlüssel (`OPDS_TOKEN`, `KOREADER_SYNC_KEY`). Damit können im Multi-User-/Authelia-Betrieb fremde Nutzerkonten imitiert oder unbeabsichtigt neue Benutzerkonten angelegt werden.

**Erwartung:** Im Multi-User- bzw. Authelia-Modus den globalen Legacy-Token-Fallback vollständig sperren und ausschließlich persönliche, benutzergebundene Tokens zulassen.

### SEC-09: Public Drops: PIN-Brute-Force, IP-Spoofing, Query-Secrets und RAM-OOM

**Schweregrad:** HIGH

Die öffentliche Ablage ([src/public_drops.rs](src/public_drops.rs)) weist vier kombinierte Schwachstellen auf:
- Fehlendes Rate-Limit vor der PIN-Prüfung (Zeilen 565-639).
- `client_ip` liest das erste (vom Client fälschbare) Element aus `X-Forwarded-For`, während [deploy/nginx-authelia.conf](deploy/nginx-authelia.conf) `$proxy_add_x_forwarded_for` nutzt und damit Client-Header weitergibt.
- [web/js/api.js](web/js/api.js) (Zeile 494) überträgt `?pin=` als Query-Parameter in URLs (Sichtbarkeit in Logs und Browser-Verlauf).
- `build_all_drops_zip` und `admin_upload_drops` lesen vollständige Dateien (`std::fs::read`) bzw. Uploads (`field.bytes()`) komplett in den Arbeitsspeicher und ermöglichen auf ressourcenarmer Hardware einen OOM-Absturz.

**Erwartung:** Rate-Limit strikt vor der PIN-Prüfung auf Basis vertrauenswürdiger Proxy-IPs (`$remote_addr` / letzter vertrauenswürdiger Hop), PIN per Header oder POST-Body übergeben, sowie ZIP-Erstellung und Datei-Uploads streamend ohne Vollpufferung im RAM umsetzen.

### SEC-10: EPUB-Reader Sanitizer-Bypass und `innerHTML`-Injektion ins App-DOM

**Schweregrad:** HIGH

Der HTML-Sanitizer in [src/reader.rs](src/reader.rs) (Zeilen 193-253) arbeitet unvollständig und lässt sich umgehen; gleichzeitig injiziert [web/js/reader.js](web/js/reader.js) (Zeile 139) die Kapitelinhalte per `innerHTML` direkt in das Haupt-DOM der Anwendung. Ein manipuliertes EPUB kann dadurch Skripte oder CSS-Manipulationen im Kontext der angemeldeten Sitzung ausführen.

**Erwartung:** Serverseitigen Sanitizer auf eine strikte Tag- und Attribut-Allowlist umstellen und Kapitel im Frontend zusätzlich in einem `<iframe sandbox="">` ohne `allow-scripts` und `allow-same-origin` kapseln.

### SEC-11: Circle-Datenschutzlecks und ungeschützte SSE-Verbindungen

**Schweregrad:** MEDIUM

Im internen Bibliotheks-Kreis ([src/circle.rs](src/circle.rs), Zeilen 626, 710-713, 769-800) wird `lent_to` immer im Katalog mitausgeliefert. Zudem gewähren `can_view_circle_cover` und `list_book_peers` auch bei `catalog_mode = 'private'` Zugriff, sobald ein anderes Sharing-Flag (etwa `share_wishlist`) aktiv ist. Im SSE-Handler ([src/api/circle.rs](src/api/circle.rs), Zeilen 251-327) fehlen ein Per-User-Verbindungslimit, eine maximale Verbindungslebensdauer, eine periodische Session-Revalidierung und ein Follow-Vorfilter vor der Datenbankabfrage.

**Erwartung:** `lent_to` nur mit expliziter Freigabe ausliefern, `can_view_circle_cover` und `list_book_peers` strikt an `catalog_mode != 'private'` binden und SSE-Streams mit Verbindungslimit, Timeout, Session-Prüfung und In-Memory-Follow-Filter absichern.

### SEC-12: `X-Forwarded-Host`-Poisoning, unlimitiertes Reservieren und unbegrenztes Limiter-Wachstum

**Schweregrad:** MEDIUM

In [src/public.rs](src/public.rs) (Zeilen 445-463) übernimmt `derive_origin` ungeprüft `X-Forwarded-Host`, was Host-Header-Poisoning für erzeugte Links und Metadaten ermöglicht. Der öffentliche Endpunkt für Wunschlisten-Reservierungen (`src/public.rs`, Zeilen 1244-1300) besitzt kein Rate-Limit. Gleichzeitig wächst `suggestion_limiter` in [src/state.rs](src/state.rs) (Zeile 20) ohne TTL-Bereinigung unbegrenzt im Speicher.

**Erwartung:** `derive_origin` gegen eine konfigurierte Basis-URL oder Host-Allowlist absichern, Reservierungen rate-limitieren und In-Memory-Rate-Limiter regelmäßig von abgelaufenen Einträgen bereinigen.

### SEC-13: Fehlende CSRF-Prüfung auf schreibenden `/api/*`-Routen

**Schweregrad:** MEDIUM

Schreibende Routen unter [src/api/mod.rs](src/api/mod.rs) prüfen weder `Origin` noch `Sec-Fetch-Site`. Bei Cookie-basierter Authentifizierung (Authelia oder künftiger Testzugang) fehlt damit eine anwendungsseitige Schutzschicht gegen Cross-Site Request Forgery.

**Erwartung:** Eine zentrale Middleware für schreibende `/api/*`-Methoden ergänzen, die `Origin` / `Referer` oder `Sec-Fetch-Site` gegen erlaubte Same-Origin-Anfragen validiert.

### F21: Service Worker cached geschützte Binaries/SSR-Seiten und bricht offline auf Dashboard und Circle

**Priorität:** P1 (Sicherheit & Offline-Zuverlässigkeit)

[web/sw.js](web/sw.js) (Zeilen 64, 84-112) speichert `/api/books/*/download` und `/asset/*` im `DATA_CACHE`, trennt Caches nicht nach angemeldetem Benutzer und leert sie weder bei `401` noch beim Nutzerwechsel. Öffentliche SSR-Seiten `/u/*` werden in `SHELL_CACHE` abgelegt, und `?v=`-Cover-Parameter lassen den Cache fortlaufend anwachsen. Umgekehrt fehlt `/api/activity` im Cache-Konzept, sodass das Dashboard offline abstürzt; `#/circle` meldet offline fälschlich „Noch keine Aktivitäten“.

**Erwartung:** Keine Buchdownloads, geschützten Assets oder `/u/*`-SSR-HTML-Seiten pauschal cachen; Caches bei `401` oder Nutzerwechsel leeren; `?v=`-Cover-Versionen bereinigen sowie saubere Offline-Fallbacks für Dashboard (`/api/activity`) und `#/circle` bereitstellen.

### F22: Fehlende Atomarität, Dateileichen und Datenverlust-Risiko beim Zusammenführen und Importieren

**Priorität:** P1 (Datenintegrität)

Mehrere mehrstufige Schreibvorgänge sind nicht gegen Teilfehler abgesichert:
- `merge_books` ([src/books.rs](src/books.rs), Zeilen 1934-1954) ignoriert Update-Fehler via `let _ =` direkt vor einem `ON DELETE CASCADE`, was bei einem Fehler zum Verlust von Lese-Historie, Zitaten oder Verknüpfungen führt.
- `clone_book` ([src/circle.rs](src/circle.rs), Zeilen 970-1100) räumt erzeugte Dateien bei einem DB-Fehler nicht auf.
- `annas_import` und `gutenberg_import` ([src/api/search.rs](src/api/search.rs), Zeilen 152 und 230) hinterlassen bei Fehlern `tmp`-Dateien.
- `bulk_action` und `import_kindle_clippings` arbeiten ohne gemeinsame Datenbanktransaktion.

**Erwartung:** Alle Update-Fehler vor Löschungen strikt prüfen und abbrechen; DB-Operationen in Transaktionen bündeln und temporäre bzw. geklonte Dateien im Fehlerfall deterministisch aufräumen.

### F23: Mobile 6-Tab-Bottom-Nav bricht um; undefinierte CSS-Tokens und fehlende Klassen

**Priorität:** P1 (Mobile-UI & Layout)

`#mobile-bottom-nav` besitzt seit Einführung von `Kreis` 6 Tabs, verwendet in [web/css/style.css](web/css/style.css) (Zeilen 1322-1326) aber weiterhin `grid-template-columns: repeat(5, minmax(0, 1fr))`. Bei 390 px Breite bricht der sechste Tab in eine zweite Zeile um und überdeckt `.bulk-bar` sowie `.toast-stack`; zudem existiert ein toter `#mbn-add`-Listener in [web/js/app.js](web/js/app.js). Gleichzeitig referenzieren `circle.js`, `tools.js`, `stats.js` und `modals.js` undefinierte CSS-Variablen (`--paper-2`, `--ink-muted`, `--font-mono`, `--border`) sowie fehlende Klassen (`.chip-meta`, `.empty-state`, `.circle-status-*`), was zu transparenten Hintergründen und ungestyltem Text führt.

**Erwartung:** Grid auf tatsächliche Tab-Anzahl bzw. saubere mobile Navigation umstellen, toten Listener entfernen und alle referenzierten CSS-Tokens und Klassen im Designsystem definieren oder auf vorhandene Tokens abbilden.

### F24: Browser-EPUB-Reader: fehlendes Weiterlesen, Scroll-Speicherung und Navigationskonflikte

**Priorität:** P2 (Lesekomfort)

Im Browser-Reader ([web/js/reader.js](web/js/reader.js)) fehlt ein direkter „Weiterlesen“-Einstieg vom Dashboard. Innerhalb eines Kapitels wird die Scroll-Position nicht gespeichert, App-Header und Bottom-Navigation bleiben im Lesemodus sichtbar, `onKey` kapert `Alt+Links` für den Browser-Zurück-Verlauf und `#reader-retry` erzeugt bei wiederholtem Fehlschlag doppelte Event-Listener.

**Erwartung:** Direkten Weiterlesen-Einstieg vom Dashboard, kapitelinterne Scroll-Position, ablenkungsfreien Lesemodus ohne App-Chrom, Schutz von Browser-Tastenkürzeln (`Alt`/`Ctrl`/`Meta`) und sauberes Listener-Lifecycle-Management umsetzen (kombiniert mit `SEC-10`).

### F25: Widersprüchliche Sharing-UI, 403-Aktionen auf fremden Büchern und Circle-UX-Lücken

**Priorität:** P2 (Bedienung & Klarheit)

Die Koexistenz von `books.shared` (Bestandsfreigabe) und `#/circle` (Kreis-Sharing) erzeugt widersprüchliche UI-Texte inklusive der falschen und fehlerhaft geschriebenen Angabe „sonst sieht nur du dieses Buch“. Auf fremden geteilten Büchern blendet [web/js/book-detail.js](web/js/book-detail.js) (Zeilen 627-676) weiterhin Owner-only-Schaltflächen ein, die beim Klick mit `403` fehlschlagen. Im Kreis fehlen eine direkte Verlinkung zu den Kreis-Einstellungen, ein optionales Notizfeld bei Anfragen und eine nutzerübergreifende Suche im Kreis.

**Erwartung:** Freigabe-Begriffe und Hinweise zwischen `books.shared` und `#/circle` eindeutig abgrenzen, Owner-Aktionen bei fehlendem Eigentum ausblenden und die fehlenden Kreis-Bedienpfade ergänzen (kombiniert mit `SEC-11`).

### F26: Barrierefreiheit und Mobile-Layout-Brüche

**Priorität:** P2 (Zugänglichkeit & Responsive Design)

Mehrere Bedienelemente verletzen Barrierefreiheits- und Mobile-Grundlagen:
- Versteckte `<input type="file" hidden>` in `book-detail.js`, `add-book.js`, `app.js` und `quotes.js` sind per Tastatur nicht direkt bedienbar.
- Verschachtelte interaktive Elemente (`<button>` in `<a>` in `app.js:174`, Buttons innerhalb `role="button"` in `modals.js:283`).
- Modales Fokusmanagement in `ui.js:78` setzt kein `inert` auf den Hintergrund und schließt `summary` nicht in `FOCUSABLE_SEL` ein.
- Unter 680 px blendet `.btn-icon-mob .btn-lbl { display: none }` Beschriftungen ohne ausreichende Alternativtexte aus.
- Mobile-CSS-Probleme: Die `quick-add-bar`-Regel bei 680 px überschreibt den 600-px-Umbruch; `.modal-dialog--wide` nutzt `92vh` statt `92dvh`; `minmax(300px, 1fr)` riskiert Überläufe auf schmalen Geräten; einzelne Touch-Targets unterschreiten 44 px.

**Erwartung:** Tastaturzugänglichkeit, gültiges semantisches HTML ohne verschachtelte Klickziele, `inert`-Modal-Isolation, zugängliche Icon-Labels, `92dvh` sowie überlauffreie 44-px-Mobile-Layouts herstellen.

### F27: Datenbank-Abfragen, fehlende SQLite-Indizes und synchrones Cover-Backfill

**Priorität:** P2 (Ressourcen & Performance)

Mehrere Codepfade belasten CPU, Datenbank und HTTP-Worker unnötig:
- `SUMMARY_SELECT` führt 5 korrelierte Subqueries pro Buchzeile aus.
- `list_public_users` und `load_public_book_detail` in [src/public.rs](src/public.rs) laden vollständige Nutzerkataloge über `list_own`; `find_duplicate_candidates` arbeitet mit $O(N^2)$.
- N+1-Abfragen treten in `sync_kindle_digital_ownership`, `list_members`, `list_book_peers` und `filter_accessible` auf.
- Es fehlen gezielte Indizes auf `reading_states(book_id, user_id)`, `books(added_by, cloned_from_book_id)` und `books(series COLLATE NOCASE)`.
- `covers::backfill_missing_covers` ([src/covers.rs](src/covers.rs), Zeilen 246-322) dekodiert Cover synchron im HTTP-Handler und umgeht `state.cover_semaphore` durch ein eigenes lokales `Semaphore::new(4)`.

**Erwartung:** Indizes per Migration ergänzen, N+1- und Full-Catalog-Abfragen durch gezielte SQL-Queries/Joins ersetzen und Cover-Backfill asynchron über `state.cover_semaphore` im Hintergrund ausführen.

### F28: Aggressives `refreshLibrary()`-Nachladen und Frontend-Race-Conditions

**Priorität:** P2 (Frontend-Stabilität)

Nach jeder Einzelaktion in `app.js`, `book-detail.js`, `circle.js` und `reader.js` löst `refreshLibrary()` 3 vollständige API-Abrufe aus. Zudem fehlen ein Navigation-Token in `renderBookDetail` (veraltete Responses können aktuelle Ansicht überschreiben), der Erhalt von Sucheingaben beim SSE-`paint()` in `circle.js` sowie das Aufräumen laufender `setTimeout`-Timer beim Schließen/Unmount in `modals.js:1224`.

**Erwartung:** Punktuelle State-Aktualisierungen statt pauschalem Voll-Reload nutzen, asynchrone Render-Pfade mit Navigation-Tokens absichern, Eingabefokus/-wert bei Live-Updates bewahren und Timer beim Unmount abbrechen.

### F29: Backend-Monolithen und unvollständige Frontend-Modularisierung

**Priorität:** P2 (Wartbarkeit; setzt `F11`/`T11` fort)

Im Backend überschreiten zentrale Dateien weiter eine handhabbare Größe (`src/books.rs` 3.086 Zeilen, `src/circle.rs` 2.129 Zeilen, `src/public.rs` 1.939 Zeilen, `src/jobs.rs` 1.908 Zeilen). Im Frontend umfasst [web/js/app.js](web/js/app.js) noch rund 2.500 Zeilen, während UI-Helfer wie `esc`, `$` und `statusLabel` in sechs Modulen dupliziert bleiben statt aus [web/js/ui.js](web/js/ui.js) importiert zu werden.

**Erwartung:** Große Rust-Module schrittweise entlang fachlicher Grenzen trennen und doppelte Frontend-Helfer konsequent in `ui.js` zentralisieren.

### F30: CI/CD-Modernisierung (Node 20 -> Node 24, `--locked`), Nginx-`resolver` und Container-Hardening

**Priorität:** P3 (Betrieb & Lieferkette)

In [.github/workflows/docker.yml](.github/workflows/docker.yml) verwenden `actions/checkout@v4`, `actions/setup-node@v4`, `actions/cache@v4` und `actions/upload-artifact@v4` noch Node 20 (abgekündigt, Umstellung auf Node-24-kompatible Action-Versionen erforderlich). Zudem fehlt `--locked` bei `cargo test`/`cargo build --release` in CI und `Dockerfile`. Im Deployment fehlt in [deploy/nginx-authelia.conf](deploy/nginx-authelia.conf) (Zeilen 27-28) ein `resolver` für `$upstream_authelia`, und im Container-Setup fehlen Härtungsoptionen (`cap_drop: [ALL]`, `read_only: true`, `mem_limit`, `pids_limit`, gepinnte Base-Image-Digests).

**Erwartung:** GitHub Actions auf aktuelle Node-24-Major-Versionen aktualisieren, `--locked` konsequent verwenden, Nginx-`resolver` ergänzen und Container-Hardening im Compose/Setup umsetzen.

### F31: Deutsche Textkonsistenz und Funktions-Feinschliff (Zitate & Leihstatus)

**Priorität:** P3 (Qualität & Detail-UX)

In der Oberfläche kursieren vier Begriffe für den Status `reading`, drei Bezeichnungen für `ownership='none'` sowie gemischte Navigationsnamen (`Tipps`/`Stats` vs. `Entdecken`/`Statistik`); zusätzlich erscheinen im Footer ein englischer Debug-String (`AUTH:... USER:...`) und das Kürzel `DL`. Funktional existiert bereits `PATCH /api/quotes/{id}` im Backend ohne zugehörige Bearbeitungsmöglichkeit im Frontend, und bei Circle-Anfragen fehlt eine Prüfung auf bereits laufende physische Ausleihen.

**Erwartung:** UI-Begriffe einheitlich auf Deutsch glätten, Debug-Strings aus dem Produktiv-Footer entfernen, Zitat-Bearbeitung in `web/js/quotes.js` freischalten und Ausleih-Kollisionen im Circle vorab prüfen.

