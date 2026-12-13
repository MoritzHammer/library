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
