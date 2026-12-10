# Findings aus Produkt-, Code- und Browserreview

Stand: 10.12.2026. Aufgaben und Abnahmekriterien stehen in [TODO.md](TODO.md).

## Umfang und Einordnung

- Öffentliche Website und nach Anmeldung Dashboard, Statistik, Empfehlungen, Buchdetails und Einstellungen mit Playwright angesehen.
- Desktop und Mobilansicht mit 390 px Breite geprüft. Keine Daten verändert, Anfragen abgesendet, Reservierungen angelegt oder E-Books heruntergeladen.
- Repräsentative Quellcodeprüfung; zentrale Codebefunde im Checkout `5c5f373c4341a42ebcfdf1632194e5f7d9f4709d` erneut abgeglichen.
- Keine vollständige Sicherheitsprüfung, Rust-Testausführung, Lastmessung oder Wiederherstellungsprobe.
- Bestandszahlen und Pixelwerte sind Momentaufnahmen der Live-Instanz, keine fest einzubauenden Sollwerte.

**Prioritäten:** P1 = Korrektheit und Zuverlässigkeit zuerst; P2 = Bedienung, Wartbarkeit und gezielter Ausbau; P3 = größere optionale Erweiterungen. Die Prioritäten sind keine Sicherheits-Schweregrade.

## Stärken und Leitplanken

Rust/Axum, SQLite/WAL und eingebettete Vanilla-JS-Module passen zum Zielprofil von höchstens fünf Nutzern. Kein Framework- oder Datenbankwechsel ohne belegten Bedarf. Eigenständiges Design, mobile Karten, OPDS/KOSync, öffentliche Wunschlisten und erklärbare Empfehlungen beibehalten.

Bereits vorhanden und nicht als neue Features zu planen: Dublettenprüfung und Merge, Metadatenabgleich pro Buch, Regale und Filter, PWA/Kapitelcache, Scanner, Ausleihen samt ICS, Wiederlesen, Zitate, Jahresziele, Reading DNA, Jahresrückblick sowie Nachtjobs und SQLite-Backups.

## Übersicht

| ID  | Priorität | Befund                                                                                             | Evidenz                                               | Aufgabe  |
| --- | --------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------- |
| F01 | P1        | Dashboard verwendet Gesamtzahl für Jahresziel                                                      | Browser und Code                                      | T01      |
| F02 | P1        | Öffentliche Such-Trefferzahl bleibt unverändert                                                    | Browser und Code                                      | T02      |
| F03 | P1        | Nachtlauf kann ausfallen und vorzeitig als gelaufen gelten                                         | Codepfad, nicht live provoziert                       | T03      |
| F04 | P1        | JavaScript-CI prüft nicht alle übergebenen Dateien                                                 | Workflow und Node-Verhalten                           | T04      |
| F05 | P1        | Import kann bei Teilfehlern Datensätze/Dateien zurücklassen                                        | Codepfad, nicht live provoziert                       | T05      |
| F06 | P1        | Vorhandene DB-Backups belegen keine vollständige Wiederherstellbarkeit                             | Code, Tests und Betriebsdokumentation                 | T06      |
| F07 | P1        | Reader koppelt Abruf an unbestätigte Fortschrittsspeicherung                                       | Codepfad, nicht offline reproduziert                  | T07      |
| F08 | P2        | Mobile Bestandsuche liegt hinter langer Wunschliste                                                | Browsermessung                                        | T08      |
| F09 | P2        | Reihenempfehlung berücksichtigt Bandreihenfolge nicht                                              | Browser und Code                                      | T09      |
| F10 | P2        | Platzhalter und auffällige Metadaten beeinträchtigen Folgefunktionen                               | Browserbeobachtung                                    | T10      |
| F11 | P2        | Große Frontend-Zentrale und vollständiges Nachladen erschweren Wachstum                            | Code; keine Lastmessung                               | T11, T12 |
| F12 | P2        | Öffentliche Buchlinks haben generische Vorschau-Metadaten                                          | Browser                                               | T13      |
| F13 | P2        | Cloudflare-Skripte werden durch die aktive CSP blockiert                                           | Browserkonsole; Ursache nicht abschließend zugeordnet | T14      |
| F14 | P2        | Architektur- und Betriebsdokumentation weichen vom Implementierungsstand ab                        | Dokumentationsabgleich                                | T15      |
| F15 | P2        | Datenfelder haben eine falsche Formattierung. Das muss nach deutschen standards formattiert werden | Dokumentationsabgleich                                | T15      |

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

**Erwartung:** Ist-Zustand, Betriebsanleitung und geplante Erweiterungen sauber trennen. Keine gemessenen Ressourcenwerte oder vollständige Wiederherstellbarkeit ohne Verifikation behaupten.
