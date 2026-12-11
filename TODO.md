# Projekt-Aufgaben (TODO)

Stand: 10.12.2026. Grundlage: [Findings aus Produkt-, Code- und Browserreview](FINDINGS.md).

Alle folgenden Aufgaben sind offen. Eine Checkbox erst nach Umsetzung und Prüfung der Abnahmekriterien schließen.

## Priorisierung und Leitplanken

- **P1:** Korrektheit, Datenintegrität, verlässlicher Betrieb und aussagekräftige Checks.
- **P2:** Bedienung, Datenqualität und gezielte Weiterentwicklung.
- **P3:** Größere optionale Erweiterungen nach Stabilisierung.
- Rust/Axum, SQLite/WAL, Vanilla-JS und ressourcenschonenden Betrieb für höchstens fünf Nutzer beibehalten. Kein Frontend-Buildstep oder neuer Dienst allein für diese Aufgaben.
- Vorhandene Features ausbauen, nicht nochmals implementieren: Regale, Filter, Metadatenabgleich, Dubletten-Merge, PWA, Scanner, Ausleihen/ICS, Wiederlesen, Zitate, Jahresziele, OPDS/KOSync und DB-Backups.
- Öffentliche Ablage und Hauptbibliothek strikt getrennt halten. Öffentliche Ansichten und Vorschauen müssen Freigaben respektieren.

## P1: Fehler beheben und Betrieb absichern

### T01: Jahresziel konsistent berechnen (F01)

- [x] Dashboard auf den jahresbezogenen Zähler umstellen; dieselbe Definition wie in der Statistik verwenden.
- **Stand 11.12.2026:** Umgesetzt über `goal_progress` in `src/stats.rs` und `web/js/goals.js`; Smoke-Test grün. `cargo test --locked` lokal grün (61 Tests, Rust 1.100.1, 11.12.2026).
- **Bereiche:** `web/js/dashboard.js`, `web/js/stats.js`, `src/stats.rs`.
- **Abnahme:** Ein Fixture mit Büchern aus mindestens zwei Jahren liefert auf Dashboard und Statistik für dasselbe Jahr denselben Fortschritt. Gesamtzahl bleibt davon unabhängig korrekt. Fehlende Ziele und ein Jahr ohne Abschlüsse sind abgedeckt.

### T02: Öffentliche Suche und Trefferzahl synchronisieren (F02)

- [x] Trefferzahl, Raster und Leerzustand über einen gemeinsamen Aktualisierungspfad pflegen. (Smoke-Test `tests/e2e/smoke.spec.mjs`)
- **Bereich:** `web/js/public.js`.
- **Abnahme:** Null Treffer zeigen `0 von N`; Teiltreffer und geleerte Suche zeigen korrekte Werte. Suche zusammen mit Besitzfilter und Sortierung testen; Eingabefokus erhalten.

### T03: Nachtlauf nachholbar und fehlerfest machen (F03)

- [x] Letzten Versuch, letzten erfolgreichen Lauf und Fehler getrennt speichern; Fälligkeit nicht auf ein 15-Minuten-Fenster begrenzen.
- [x] Verpasste Läufe nach Neustart nachholen und begrenzte Wiederholungen vorsehen.
- **Stand 11.12.2026:** Umgesetzt in `src/jobs.rs` (`scheduler_decision`, `scheduler_tick`), Status im Nacht-Jobs-Dialog. Tests geschrieben; `cargo test --locked` lokal grün (61 Tests, Rust 1.100.1, 11.12.2026); CI-Lauf noch bestätigen. Keine Migration nötig (Werte in `app_settings`).
- **Bereich:** `src/jobs.rs`, bei Schemaänderungen neue Migration.
- **Abnahme:** Tests für Neustart nach dem Zeitfenster, belegten Queue-Lock, Fehler und späteren Erfolg, deaktivierten Zeitplan, Tageswechsel und doppelte Scheduler-Ticks. Kein paralleler oder mehrfach erfolgreicher Tageslauf; Status und Fehler sind sichtbar.

### T04: JavaScript-CI korrigieren und Smoke-Tests ergänzen (F04)

- [x] Alle Dateien unter `web/js/` sowie `web/sw.js` einzeln mit `node --check` prüfen; Node-Version explizit festlegen. (`scripts/check-js.sh`, `.nvmrc`; ES-Module werden ausdrücklich als ESM geprüft, da `node --check modul.js` Fehler sonst übersieht)
- [x] Playwright-Smoke-Tests für Suche/Trefferzahl, Jahresziel-Konsistenz, direkte öffentliche Buchlinks und mobile Navigation ergänzen. (`tests/e2e/`, 390 px und Desktop, gemockte API)
- [x] Fehlerhaftes Check-Muster auch in `AGENTS.md` und `docs/ARCHITECTURE.md` ersetzen.
- **Abnahme:** Ein gezielt fehlerhaftes beliebiges JS-Modul lässt die CI scheitern, danach Teständerung entfernen. Tests nutzen isolierte Fixtures statt der produktiven Bibliothek und prüfen 390 px sowie Desktop. Rust-Tests bleiben Pflicht.

### T05: Import bei Teilfehlern konsistent halten (F05)

- [x] DB- und Dateisystemschritte mit Staging oder kompensierendem Aufräumen absichern.
- [x] Wiederanlaufbaren Integritätscheck für zurückgebliebene Importartefakte vorsehen.
- **Stand 11.12.2026:** Umgesetzt (Transaktion plus Aufräumen in `ingest_inner`, `check_import_integrity` im Nachtlauf). Tests für Ordneranlage, Ablegen, Insert, bestehendes Buch, Wiederholung, Dublette und Integritätscheck geschrieben; `cargo test --locked` lokal grün (61 Tests, Rust 1.100.1, 11.12.2026); CI-Lauf noch bestätigen.
- **Bereich:** `src/ingest.rs`.
- **Abnahme:** Fehler bei Verzeichnisanlage, Rename/Copy und Dateidatensatz-Insert hinterlassen keine neuen verwaisten Bücher oder Dateien. Bestehende Bücher/Dateien bleiben erhalten. Wiederholung und Dublettenfall sind getestet; Fehler werden gemeldet.

### T06: Vollständiges Backup und Restore nachweisen (F06)

- [x] Vorhandene SQLite-Backups um einen dokumentierten Gesamtbackup-Ablauf mit Büchern, Covern und weiteren erforderlichen persistenten Dateien ergänzen.
- [x] Konsistenten Snapshot oder kontrollierten Stopp, externe Kopie und Aufbewahrung dokumentieren; JSON-Katalogexport klar abgrenzen.
- [x] Restore-Test in ein leeres, isoliertes Ziel hinzufügen.
- **Stand 11.12.2026:** Ablauf in `SETUP.md` (Weg A Snapshot plus Archiv, Weg B kontrollierter Stopp, Aufbewahrung, Abgrenzung Export), Prüfbefehl `library verify-restore <DATA_DIR>` (`src/backup_verify.rs`) und Restore-Test geschrieben; `cargo test --locked` lokal grün (61 Tests, Rust 1.100.1, 11.12.2026); CI-Lauf noch bestätigen.
- **Bereiche:** `src/jobs.rs`, `SETUP.md`, `src/transfer.rs`, Tests.
- **Abnahme:** Wiederhergestellte DB besteht Integritätsprüfung und enthält Fixture-Bücher, Nutzerzuordnungen und Lesestände; Mediendateien stimmen per Prüfsumme. Ein Buch lässt sich nach Restore öffnen. Fehlende Medien werden erkannt; produktive Daten bleiben unberührt.

### T07: Reader-Fortschritt explizit und ehrlich speichern (F07)

- [x] Kapitelabruf ohne implizite Statusänderung ausliefern; Fortschritt separat schreiben und erst nach Bestätigung als synchronisiert markieren.
- [x] Offline-Fortschritt persistent vormerken und beim Wiederverbinden übertragen.
- **Stand 11.12.2026:** Umgesetzt (`PUT reader-progress` mit Konflikterkennung, `web/js/progress-sync.js`). Playwright: Erfolg, Schreibfehler, Offline-Lesen, Neustart offline, Wiederverbinden, Konflikt (beide Auflösungen). Rust-Tests für Konfliktregeln geschrieben; `cargo test --locked` lokal grün (61 Tests, Rust 1.100.1, 11.12.2026); CI-Lauf noch bestätigen.
- **Bereiche:** `src/api/extra.rs`, `web/js/api.js`, `web/js/reader.js`, `web/sw.js`.
- **Abnahme:** Tests für Schreibfehler, Cache-Treffer, Offline-Lesen, Browserneustart und Wiederverbindung. Keine falsche Erfolgsmeldung, keine still verlorenen Updates; veraltete Offline-Updates überschreiben neueren Gerätefortschritt nicht unbemerkt.

## P2: Bedienung und Datenqualität

### T08: Öffentliche Bibliothek mobil direkt zugänglich machen (F08)

- [x] Bestand, Wunschliste und aktuelle Lektüre oben direkt erreichbar machen; Bestandsuche nicht hinter allen Wünschen platzieren. (klebende Bereichsnavigation mit Ankern)
- [x] Initiale Kartenmenge begrenzen und weitere Einträge zugänglich nachladen/anzeigen. (24 Bestand, 8 Wünsche, "Weitere anzeigen" mit Fokus auf erste neue Karte; nebenbei mobiler Leisten-Layoutfehler behoben. Tests: `tests/e2e/public-mobile.spec.mjs`)
- **Bereiche:** `web/js/public.js`, `web/css/style.css`.
- **Abnahme:** Bei 390 px sind Sektionswechsel ohne Scrollen durch die Wunschliste erreichbar. Suche erfasst den gesamten freigegebenen Bestand, nicht nur gerenderte Karten. Tastaturbedienung, leere Sektionen, Direktlinks und Zurücknavigation funktionieren.

### T09: Nächsten ungelesenen Reihenband empfehlen (F09)

- [x] Bandnummer in die Empfehlung einbeziehen und den nächsten bekannten ungelesenen Band bevorzugen.
- [x] Unbekannte oder widersprüchliche Reihenfolge kennzeichnen statt eine Reihenfolge vorzutäuschen.
- **Stand 11.12.2026:** Umgesetzt in `src/discover.rs` (`plan_series`): nächster bekannter ungelesener Band +45, spätere Bände +4 mit Hinweis "erst Band X lesen", fehlende Bände benannt, unbekannte/widersprüchliche Nummern gekennzeichnet. Tests für alle Abnahmefälle und Mood-Filter geschrieben; `cargo test --locked` lokal grün (61 Tests, Rust 1.100.1, 11.12.2026); CI-Lauf noch bestätigen. Ausgabenübergreifend (DE/EN) erst nach T16.
- **Bereiche:** `src/discover.rs`, `web/js/discover.js`.
- **Abnahme:** Tests für Band 1 gelesen/Band 2 und 3 ungelesen, Zwischenbände, fehlende Nummern und abgeschlossene Reihen. Empfehlungsgrund bleibt sichtbar; Mood-Filter funktionieren weiter.
- **Abhängigkeit:** Einfache Bandreihenfolge unabhängig von T16 umsetzen; ausgabenübergreifende Erkennung nach T16 ergänzen.

### T10: Metadaten-Qualitätsinbox mit Feldherkunft (F10)

- [ ] Prüfbare Hinweise für Platzhaltertitel, unbekannte Autoren, verdächtige Seitenzahlen, abweichende Autorenschreibweisen und widersprüchliche Reihen sammeln.
- [ ] Korrekturkandidaten mit Quelle, bisherigem Wert und Vorschau pro Feld anbieten; manuelle Korrekturen vor automatischem Überschreiben schützen.
- **Bereiche:** `src/providers/`, `src/books.rs`, API und Verwaltungsoberfläche.
- **Abnahme:** Jeder Hinweis erklärt seine Regel und kann bestätigt oder verworfen werden. Auffällige Werte sind nicht automatisch Fehler. Kein unbestätigtes Massenüberschreiben; erlaubte Korrekturen aktualisieren abhängige Ansichten.

### T11: Frontend-Verantwortlichkeiten aufteilen (F11)

- [ ] Buchdetails, Tools und Hinzufügen/Import schrittweise aus `web/js/app.js` in ES-Module auslagern.
- **Abnahme:** Bestehende Routen, Events, Dialoge und Tastaturaktionen bleiben funktional. Gemeinsame Helfer wiederverwenden; kein Frameworkwechsel und keine zyklischen Imports. T04-Smoke-Tests vor und nach dem Split ausführen.

### T12: Katalogwachstum messen und gezielt optimieren (F11)

- [ ] Reproduzierbare Messung mit 350, 1.000 und 5.000 Fixture-Büchern einschließlich mehrerer Regale/Zitate auf einem dokumentierten Referenzsystem erstellen.
- [ ] Ladezeiten, Payload, DOM-Knoten und Speicherbedarf erfassen; danach überprüfbare Budgets festlegen.
- [ ] Nur bei belegtem Bedarf vollständiges Nachladen durch serverseitige Filter/Pagination oder inkrementelle Updates ersetzen.
- **Bereiche:** `src/books.rs`, API, `web/js/app.js`, `web/js/public.js`.
- **Abnahme:** Vorher-/Nachher-Messung mit identischen Fixtures. Suche, Sortierung und Zähler berücksichtigen den vollständigen berechtigten Bestand; kein vorschneller DB-Wechsel.

### T13: Öffentliche Buchlinks mit passenden Vorschauen (F12)

- [ ] Titel, Beschreibung, Canonical-Link sowie Open-Graph-Titel, -Beschreibung und -Cover pro freigegebenem Buch ausliefern.
- **Abnahme:** Metadaten sind bereits im initialen HTML ohne JavaScript verfügbar. Direktaufruf und Neuladen funktionieren; private oder nicht freigegebene Bücher geben keine Buchdaten oder Cover preis. Fallback für fehlende Cover vorhanden.

### T14: CSP-Konflikt im Deployment auflösen (F13)

- [ ] Herkunft und Notwendigkeit der blockierten Cloudflare-/Inline-Skripte bestimmen.
- [ ] Nicht benötigte Einbindung deaktivieren oder benötigte Einbindung gezielt CSP-kompatibel gestalten.
- **Abnahme:** Kein entsprechender CSP-Fehler bei öffentlichen Seiten und `/app`; keine pauschale Freigabe mit `unsafe-inline` oder Wildcards. Deployment-spezifische Lösung dokumentieren.

### T15: Architektur- und Betriebsdokumentation abgleichen (F14)

- [x] Migrationsstand, bereits implementierte Nachtjobs/Backups und Modulverantwortlichkeiten in `README.md`, `docs/ARCHITECTURE.md` und `SETUP.md` aktualisieren. (ARCHITECTURE neu als reiner Ist-Zustand ohne veraltende Zählwerte; README: Migrationen, Datenordner, Export-Abgrenzung; SETUP-Backup aus T06)
- **Abnahme:** Ist-Zustand und offene Aufgaben sind klar getrennt. Backup-Anleitung entspricht T06; Syntaxcheck entspricht T04. Dokumentationszahlen stimmen mit dem Repository überein oder werden ohne schnell veraltende Zählwerte beschrieben.

## P3: Größere Funktionsausbauten

### T16: Werke, Ausgaben und vorhandene Exemplare/Dateien unterscheiden

- [ ] Datenmodell und Migration für gemeinsames Werk, getrennte Sprach-/Format-Ausgaben und vorhandene Exemplare/Dateien entwerfen und umsetzen.
- [ ] Vorhandene Bücher kontrolliert zuordnen; manuelle Korrektur von Zuordnungen ermöglichen.
- **Abnahme:** Deutsche und englische Ausgabe bleiben erhalten, sind aber als dasselbe Werk erkennbar. Dateien, ISBNs, Lesedurchgänge, Notizen und Nutzerzuordnungen gehen nicht verloren. Zählregeln für Statistiken/Ziele explizit festlegen und testen.
- **Abhängigkeit:** T05 und T06 vor Datenmigration abschließen; anschließend T09 um ausgabenübergreifende Reihenfortsetzung ergänzen.

### T17: Frei definierbare intelligente Regale

- [ ] Bestehende Filterkombinationen benutzerbezogen als dynamisches Regal speichern.
- **Beispiel:** Ungelesen, digital vorhanden, unter 350 Seiten, Priorität mindestens 6.
- **Abnahme:** Regelvorschau und Ergebnis stimmen überein; Änderungen an Büchern aktualisieren Mitgliedschaft automatisch. Manuelle Regale bleiben unverändert nutzbar. Andere Nutzer und private Daten werden nicht einbezogen.

### T18: Vollständige Bücher gezielt offline mitnehmen

- [ ] Für unterstützte EPUBs alle erforderlichen Kapitel und Bilder gezielt herunterladen; Offline-Verfügbarkeit, Speicherbedarf und Entfernen anbieten.
- [ ] Vorhandenen PWA-Cache erweitern statt einen zweiten Offline-Mechanismus einzuführen.
- **Abnahme:** Ein vorher nicht geöffnetes Kapitel samt Bildern funktioniert im Flugmodus nach Browserneustart. Speicherlimit, unvollständiger Download, Abmeldung und Nutzerwechsel sind berücksichtigt; Fortschritt wird über T07 synchronisiert.
- **Abhängigkeit:** T07 zuerst abschließen.

## Bestehender Backlog

### T19: Bibliotheksintegration für KOReader, Onleihe und OverDrive

Priorität: P3. Zunächst technische Machbarkeit und lesende Integration, anschließend nur nachgewiesen unterstützte Ausleihe-/Dateiabläufe umsetzen.

#### Ziel

Die Anwendung soll externe Bibliotheksangebote als zusätzliche Medienquelle integrieren. Nutzer können Bibliothekskonten hinterlegen, verfügbare E-Books und Zeitschriften durchsuchen, Magazine abonnieren und Titel direkt für KOReader bereitstellen.

#### Zu prüfende Quellen

- Onleihe 24/7
- OverDrive / Libby
- Generische OPDS-Kataloge
- Vorbereitung für weitere Bibliotheken

#### Rahmenbedingungen

- Keine neuen Cloud-Dienste erforderlich.
- Integration muss optional sein.
- Keine Bibliotheks-Zugangsdaten im Klartext protokollieren.
- Bibliotheksfunktionen müssen Multi-User-fähig sein.
- KOReader-Synchronisation muss mit bestehender OPDS- und KOSync-Infrastruktur zusammenarbeiten.
- Offizielle Schnittstellen, Nutzungsbedingungen, Authentifizierung und DRM-/Formatgrenzen je Provider zuerst dokumentieren. Keine DRM-Umgehung und kein pauschales Versprechen eines EPUB-Imports.
- Phase 1 bietet Katalogsuche, Verfügbarkeit, Fristen und Deep Links, soweit vom Provider unterstützt. Kontozugriff und automatisches Bereitstellen erst nach erfolgreichem Machbarkeitsnachweis.
- Die folgenden neuen Dateien sind Vorschläge, keine vorhandenen Module. Neue HTTP-Handler an die bestehende Struktur unter `src/api/` anbinden.

#### Umsetzungsschritte

1. [ ] **Neue Bibliotheksdatenquelle einführen (`src/library_sources.rs`, vorgeschlagen)**
   - Neues Konzept `LibraryProvider` einführen.
   - Unterstützte Provider:
     - `Onleihe`
     - `OverDrive`
     - `OPDS`
   - Quellen einem Benutzer zuordnen.

2. [ ] **Bibliothekskonten verwalten (`src/api/library_accounts.rs`, vorgeschlagen)**
   - CRUD-API für Bibliothekszugänge.
   - Zugangsdaten verschlüsselt speichern.
   - Verbindungstest bereitstellen.

3. [ ] **Katalogsuche (`src/api/library_search.rs`, vorgeschlagen)**
   - Suche über alle konfigurierten Bibliotheken.
   - Suchergebnis enthält Titel, Autor, Cover, Bibliothek, Verfügbarkeit, Leihstatus und Dateityp.

4. [ ] **Zeitschriften-Abonnements (`src/api/library_subscriptions.rs`, vorgeschlagen)**
   - Benutzer können Magazine abonnieren.
   - Hintergrundjob prüft neue Ausgaben.
   - Neue Ausgaben erscheinen im Dashboard.

5. [ ] **Optionaler Import über den bestehenden Importablauf (`src/ingest.rs`)**
   - Nur rechtmäßig zugängliche, technisch unterstützte Dateien übernehmen; nicht unterstützte Ausleihen bleiben Deep Links.
   - Cover und Metadaten importieren.
   - Lesetracking sofort verfügbar machen.

6. [ ] **KOReader-Integration (`src/opds.rs`, `src/koreader.rs`)**
   - Bibliothekstitel in KOReader sichtbar machen.
   - Titel über vorhandenen OPDS-Feed bereitstellen.
   - Fortschritt über KOSync synchronisieren.
   - Bibliotheksquelle als Metadatum speichern.

7. [ ] **Dashboard-Erweiterung (`web/js/dashboard.js`)**
   - Widget „Bibliotheken“.
   - Widget „Neue Magazin-Ausgaben“.
   - Widget „Ausleihen laufen bald ab“.

8. [ ] **Dokumentation (`SETUP.md`)**
   - Einrichtung von Onleihe-, OverDrive- und OPDS-Konten dokumentieren.
   - Unterstützte KOReader-Versionen dokumentieren.
   - Bekannte Einschränkungen erläutern.

**Abnahme:** Pro Quelle dokumentierte Fähigkeiten und Grenzen; Tests mit Provider-Fixtures für Suche, leere Ergebnisse, Ablauf, Fehler und Nutzertrennung. Quellen bleiben optional; Provider-Ausfall beeinträchtigt die lokale Bibliothek nicht. Zugangsdaten tauchen weder in Logs noch Exporten auf.

### T20: Datumsdarstellung vereinheitlichen

Priorität: P2. Bestehende Anforderung aus diesem Backlog.

- [x] Sichtbare Datumsangaben einheitlich in der gewünschten Reihenfolge `TT/MM/JJJJ` ausgeben; gemeinsame Formatierung verwenden. (`web/js/dates.js`, Smoke-Test mit `de-DE` und `en-US`; "heute" wird lokal statt in UTC bestimmt)
- [ ] Native `input[type=date]` gesondert prüfen: Die Darstellung hängt von Browser und Betriebssystem ab, der übermittelte Wert bleibt ISO `YYYY-MM-DD`.
- **Offen, Entscheidung nötig:** 11 native Datumsfelder zeigen das Format der Browsersprache (z. B. `12/11/2026` in en-US). Erzwingen lässt sich das nicht. Optionen: (a) nativ lassen (Kalender-Picker bleibt), (b) eigenes Textfeld `TT/MM/JJJJ` mit Prüfung und ISO-Wert im Hintergrund (Picker entfällt).
- **Abnahme:** Dashboard, Buchdetails und Statistik mit deutscher und englischer Browser-Locale prüfen. Kalenderdatum bleibt über Zeitzonenwechsel hinweg korrekt. Falls die native Eingabe die geforderte Darstellung nicht garantiert, eine zugängliche Lösung festlegen und testen, nicht nur ein wirkungsloses Formatattribut setzen.

### T21: Optionalen Testzugang parallel zu Authelia umsetzen

Priorität: P3. Vor Umsetzung Schreibrechte und Datenisolation ausdrücklich festlegen; kein unkontrollierter Zugriff auf produktive Nutzerdaten.

## Ergänzungen: Fokus schärfen und Alltagsabläufe verbessern

### T23: RSS-/BookTok-Bereich vollständig entfernen
Priorität: P2

- [x] Feed-Tab aus Desktop- und Mobilnavigation entfernen.
- [x] Zugehörige Frontend-Module, API-Endpunkte und Abruflogik entfernen.
- [x] Service-Worker-Cache und Dokumentation bereinigen.
- [x] Alte Feed-Links kontrolliert auf eine bestehende Ansicht führen.
- [x] Bestehende Bücher und Wunschlisteneinträge erhalten.
- [x] OPDS und KOReader/KOSync unverändert erhalten.
- **Stand 11.12.2026:** Entfernt: Tabs (Desktop, Menü, Bottom-Nav), `web/js/feeds.js`, `src/feeds.rs`, API-Routen `/api/feeds*`, `net::fetch_text_limited`, Feed-CSS, Service-Worker-Einträge, Doku. `#/feeds` führt mit Hinweis zu Entdecken. Tabellen `rss_feeds`/`rss_items` bleiben bewusst bestehen (keine destruktive Migration); bei Bedarf später per Migration löschen. Test in `tests/e2e/smoke.spec.mjs`; Rust-Teil: `cargo test --locked` lokal grün (61 Tests, Rust 1.100.1, 11.12.2026); CI-Lauf noch bestätigen.

### T24: Versehentliche Änderungen gezielt rückgängig machen
Priorität: P2

- [ ] Rückgängig für Status, Besitzart, Regal und manuellen Fortschritt anbieten.
- [ ] Bei Mehrfachänderungen individuelle Vorwerte wiederherstellen.
- [ ] Neuere Änderungen anderer Geräte nicht still überschreiben.
- [ ] Fehler bei der Wiederherstellung sichtbar anzeigen.

### T25: Sync-Diagnose und bewusste Konfliktauflösung
Priorität: P2

- [ ] Gerätefortschritt mit Quelle, Zeitpunkt und Bestätigungsstatus anzeigen.
- [ ] Ausstehende Offline-Updates kennzeichnen.
- [ ] Widersprüchliche Positionen bewusst auflösen lassen.
- [ ] Unterschiedliche Ausgaben nicht ungeprüft gleichsetzen.
- [ ] Bestehende Sync-Historie erhalten.

Abhängigkeit: T07; Ausgaben-Zuordnung später mit T16 ergänzen.

### T26: Optionalen Leseplan pro Buch anbieten
Priorität: P3

- [ ] Optionales Abschlussdatum für ein aktives Buch hinterlegen.
- [ ] Tagesbedarf aus Restseiten und verfügbaren Lesetagen berechnen.
- [ ] Eigenes Lesetempo nur bei ausreichender Datenbasis verwenden.
- [ ] Plan pausieren, verschieben und entfernen können.
- [ ] Keine scheinpräzisen Prognosen oder zusätzliche Streak-Pflicht.

Beispiel: 240 Restseiten / 12 Lesetage = 20 Seiten pro Lesetag.
Abhängigkeit: T01 und T20; Datenqualität aus T10 berücksichtigen.

### T27: „Schnell hinzufügen“ ein- und ausblendbar machen
Priorität: P2

- [x] Gesamte Leiste über einen dauerhaft erreichbaren Schalter ein-/ausblenden.
- [x] Einstellung pro Benutzer dauerhaft speichern.
- [x] Ohne gespeicherte Präferenz zunächst sichtbar lassen.
- [x] Bibliothekssuche und Filter unabhängig davon nutzbar halten.
- [x] Regulären Buch-hinzufügen-Button weiterhin anbieten.
- [x] Eingaben beim Einklappen erhalten und Tastaturbedienung sicherstellen.
- **Stand 11.12.2026:** Umgesetzt (`web/js/app.js`, Tests `tests/e2e/quickadd.spec.mjs`). Gespeichert pro Nutzer im Browser (`localStorage`, nach Nutzername getrennt). Geräteübergreifend später über `/api/me/settings` möglich (braucht Migration).

### T28: Online Epub Reader mit Kindle Fortschritt syncen und andersrum
Priorität: P2

- [x] Geht das überhaupt? Ohne Jailbreak nicht verlässlich (keine öffentliche Whispersync-API, Goodreads-API eingestellt); mit KOReader auf dem Kindle ja, über das vorhandene KOSync.
- [x] Konzept erstellen: [docs/konzept-kindle-sync.md](docs/konzept-kindle-sync.md)
- [ ] Absprechen (Fragen im Konzept, Abschnitt "Zur Abstimmung")
- **Gefundene Lücke (für T25):** KOSync setzt `current_page`, aber nicht `current_chapter`; der Online-Reader startet nach KOReader-Lesen beim alten Kapitel, und die Konflikterkennung aus T07 sieht KOReader-Fortschritt nicht. Abhilfe: Prozent in Kapitel umrechnen (siehe Konzept).


### T29: Bei manchen mobilen menüs nochmal die schließen menüs anschauen
Priorität: P2

- [x] Sind teilweise doppelt
- [x] macht dann keinen sinn
- **Stand 11.12.2026:** Mobilmenü hat nur noch den Header-Schalter (Beschriftung folgt dem Zustand, Escape schließt). Öffentliche Anfrage: doppeltes Kreuz entfernt, Zeilen-Entfernen mobil beschriftet. Dashboard: Kreuz bleibt in der Titelzeile, Fokus kehrt zum Schalter zurück. Smoke-Test in `tests/e2e/smoke.spec.mjs`.

#### Ziel

Freunde und Tester sollen die Anwendung über einen eigenen Zugang (`testuser`) ausprobieren können, ohne dass ein Authelia-Account benötigt wird oder administrative Bereiche gefährdet sind. Bevorzugt mit isolierten Demo-Daten; falls Live-Daten angezeigt werden sollen, nur explizit freigegebene Inhalte und klar festgelegte Schreibrechte.

#### Rahmenbedingungen & Sicherheit

- Der Zugang darf nur aktiv sein, wenn die neue Umgebungsvariable `TEST_USER_TOKEN` explizit gesetzt ist.
- Der Nutzername für diese Sitzungen lautet fest `testuser` und darf niemals den Rechten von `ADMIN_USER` entsprechen.
- Zugriff auf die öffentliche E-Book-Ablage (`public_drops.rs`) bleibt weiterhin strikt auf `ADMIN_USER` beschränkt.
- Keine neuen externen Cargo-Crates oder Node-Abhängigkeiten einführen.

#### Umsetzungsschritte

1. [ ] **Konfiguration erweitern (`src/config.rs`)**
   - Optionale Umgebungsvariable `TEST_USER_TOKEN` einlesen (Standard: deaktiviert, wenn leer oder nicht gesetzt).

2. [ ] **Login-Endpunkt unter `/api/public/*` anlegen (`src/auth.rs` / `src/main.rs`)**
   - Route `POST /api/public/test-login` bereitstellen.
   - Token im Constant-Time-Vergleich prüfen.
   - Sitzungs-Cookie setzen.
   - Logout-Endpunkt bereitstellen.

3. [ ] **Auth-Extractor anpassen (`src/auth.rs`)**
   - Test-Cookie oder `X-Test-Token` prüfen.
   - Benutzerkontext auf `testuser` setzen.
   - Sonst unverändert Authelia verwenden.

4. [ ] **Frontend-Login-Maske ergänzen (`web/index.html`, `web/js/public.js`)**
   - Test-Zugang auf der öffentlichen Startseite.
   - Automatische Weiterleitung nach `/app`.
   - Abmelde-Schaltfläche anzeigen.

5. [ ] **Optionale Daten-Bereinigung (`src/jobs.rs`)**
   - Testdaten des Benutzers `testuser` optional bereinigen.

6. [ ] **Dokumentation & Verifikation (`SETUP.md`)**
   - `TEST_USER_TOKEN` dokumentieren.
   - Reverse-Proxy-Regel dokumentieren.
   - Admin-Schutz verifizieren.

**Abnahme:** Deaktiviert ohne Konfiguration; ungültige/abgelaufene Sitzung abgewiesen; Logout, Login-Begrenzung, Cookie-Schutz und CSRF für schreibende Cookie-Endpunkte getestet. Weder Admin-APIs noch fremde private Daten oder Änderungen an fremden Beständen zugänglich. Proxy-Konfiguration bewahrt Authelia-Schutz für reguläre Zugänge.

### T22: Browser-unabhängigen ISBN-Barcode-Scanner umsetzen

Priorität: P3. Vorhandenen Kamera-, Foto- und Serien-Scan um einen Fallback erweitern.

#### Ziel

Der Kamera-Scanner (`web/js/scanner.js`) soll EAN-13/ISBN-Barcodes zuverlässig auf allen gängigen Browsern erkennen, ohne externe CDNs oder einen Build-Step zu verwenden.

#### Umsetzungsschritte

1. [ ] **Feature-Detection beibehalten (`web/js/scanner.js`)**
2. [ ] **Lokalen WASM-Fallback integrieren (`web/js/vendor/`)**
3. [ ] **Canvas-Scan-Loop für Fallback-Browser (`web/js/scanner.js`)**
4. [ ] **UI-Feedback anpassen (`web/js/scanner.js`, `web/index.html`)**
5. [ ] **Service Worker & Asset-Embedding aktualisieren (`web/sw.js`, `src/assets.rs`)**
6. [ ] **Pflicht-Checks und Tests**

**Abnahme:** EAN-13/ISBN mit und ohne `BarcodeDetector` in Chromium, Firefox und WebKit prüfen. Ungültige Prüfziffern, Kameraverweigerung, Serien-Scan-Dubletten und manuelle Eingabe abdecken. Fallback wird nur bei Bedarf lokal geladen; kein CDN, keine Bildübertragung, kein Bundler. Drittanbieter-Lizenz und Ausnahme vom Abhängigkeitsminimum vor Aufnahme dokumentieren.

## Empfohlene Reihenfolge und Definition of Done

1. T01/T02 beheben und mit T04 absichern.
2. T03, T05, T06 und T07 für verlässlichen Betrieb abschließen.
3. T08, T09, T10 und T20 für bessere Bedienung und Datenqualität umsetzen.
4. T11 bis T15 passend zu den betroffenen Bereichen nachziehen; große optionale Erweiterungen erst anschließend.

Für jede Implementierungsaufgabe:

- Abnahmekriterien und relevante Regressionstests erfüllen; keine Produktivdaten für automatisierte Tests verwenden.
- Bestehendes Verhalten, Nutzertrennung und öffentliche Freigaben erhalten.
- Bei Frontend-Änderungen Service-Worker-Version und Asset-Embedding gemäß `AGENTS.md` aktualisieren.
- Passende Syntaxchecks, Rust-Tests und Build ausführen; direkt betroffene Dokumentation aktualisieren.
- Befund/Aufgabe erst nach nachvollziehbarer Verifikation schließen; Ergebnis und gegebenenfalls Restumfang festhalten.


### T30: Neues icon einarbeiten, als SVG implementieren und öffentlich und im Dashboard mehr implementieren
Priorität 1
- unter icons/new
- [x] Neues Logo als SVG im Header, auf der öffentlichen Startseite (animiert), auf öffentlichen Nutzerseiten und im Dashboard (`web/js/brand.js`).
- [x] Favicon wechselt mit Tag-/Nachtmodus der App (`icon-light.svg`/`icon-dark.svg`), ohne Wahl per `prefers-color-scheme` (`icon.svg`).
- [x] PWA-PNGs aus dem SVG neu erzeugt (`design/icons/render_pngs.py`), Maskable mit sicherer Zone.
- **Grenze:** Installierte PWA- und Apple-Touch-Icons können nicht automatisch zwischen Tag und Nacht wechseln; das Web-Manifest unterstützt das nicht. Sie nutzen die dunkle Variante passend zu `background_color`.

  ## Ergänzungen aus Code- und Prozessreview (F16 bis F20)

### T31: Öffentliche Ablage absichern und Anna's Archive optional machen (F16)
Priorität: P1

- [ ] Öffentliche Ablage nur mit PIN oder Anmeldung ausliefern; ohne PIN erst nach ausdrücklicher Freigabe-Einstellung starten.
- [ ] Anna's-Archive-Suche, -Import und -Nachtjobs standardmäßig deaktivieren und nur per Einstellung aktivieren.
- [ ] README, SETUP und `.env.example` entsprechend anpassen und zurückhaltend formulieren.
- **Bereiche:** `src/config.rs`, `src/public_drops.rs`, `src/providers/annas.rs`, `src/jobs.rs`, Dokumentation.
- **Abnahme:** Frische Installation ohne zusätzliche Variablen liefert keine öffentlichen Downloads aus und führt keine Anna's-Archive-Abrufe aus. Tests für fehlenden, falschen und korrekten PIN. Bestehende Installationen erhalten einen klaren Hinweis statt stiller Verhaltensänderung.
- **Offene Frage:** Rechtliche Zulässigkeit der bereitgestellten Inhalte klärt der Betreiber.

### T32: Risikogeleitete Tests für Auth, Rollen und Fehlerpfade (F17)
Priorität: P2

- [ ] Tests für Proxy-Vertrauen und Header-Auth (`src/auth.rs`), inklusive leerer und zu breiter `TRUSTED_PROXIES`.
- [ ] Handler-Tests für Berechtigungen mit mindestens zwei Nutzern (F19, SEC-03).
- [ ] Security-Regressionstests aus T36 bis T40 in die CI aufnehmen und Findings erst nach erfolgreicher Verifikation schließen.
- [ ] Fehlerpfade aus T03, T05 und T07 zusammen mit diesen Aufgaben abdecken, nicht nachträglich.
- **Abnahme:** Jeder behobene P1-Befund und jede SEC-Maßnahme hat mindestens einen Regressionstest, der vor dem Fix scheitert. Tests nutzen isolierte Fixtures; `cargo test` bleibt in der CI Pflicht.

### T33: Icon-Rohdateien aus dem Auslieferungsordner entfernen (F18)
Priorität: P2

- [x] PNG-Rohbilder, SVG-Entwürfe und `icons.txt` aus `web/icons/new/` nach `design/icons/` (außerhalb von `web/`) verschieben. (`icons.txt` enthielt nur "create folder" und wurde entfernt)
- [x] Im Rahmen von T30 nur optimierte, referenzierte Icons unter `web/icons/` ablegen; Dateinamen in `kebab-case`. (`web/` vorher ca. 7,7 MB, nachher ca. 0,8 MB)
- **Abnahme:** `web/` enthält keine unreferenzierten Dateien; Binary- und Image-Größe vorher und nachher festhalten. Icons für Tag-, Nachtmodus und PWA funktionieren weiter.

### T34: Rollenmodell für Bestandsänderungen festlegen (F19)
Priorität: P2

- [ ] Entscheiden und dokumentieren, wer Bücher und Dateien ändern, zusammenführen und löschen darf.
- [ ] Entscheidung in `update`, `delete_one`, `delete_file`, `bulk_action` und `merge_duplicates` durchsetzen.
- [x] Löschungen und Zusammenführungen mit Nutzer und Zeitpunkt protokollieren. (Tabelle `audit_log`, Migration `0016_audit_log.sql`, Modul `src/audit.rs`; protokolliert `delete_one`, Stapel-Löschen, `delete_file` und `merge_duplicates`; Tests in `src/api/audit_tests.rs`)
- **Offen, Entscheidung nötig:** Wer darf löschen und zusammenführen (alle gleichberechtigt, nur Admin oder nur der hinzufügende Nutzer)? Bis dahin gilt weiter das bisherige Verhalten; die Protokollierung ist davon unabhängig. Erst nach der Entscheidung 403-Prüfungen und Tests für Admin und normalen Nutzer ergänzen.
- **Bereiche:** `src/api/books.rs`, `src/api/extra.rs`, `src/books.rs`, `AGENTS.md`.
- **Abnahme:** Tests mit Admin und normalem Nutzer für jede betroffene Aktion. Nicht berechtigte Aktionen liefern 403 und ändern nichts. Abhängigkeit: Wiederherstellung über T24.

### T35: Änderungs- und Auslieferungsprozess absichern (F20)
Priorität: P3

- [ ] Änderungen über Branch und Pull Request mit grüner CI nach `main` bringen; Branch-Schutz für `main` aktivieren.
- [ ] Commits thematisch getrennt halten, ein Feature oder Fix pro Commit.
- [ ] Versionierte Image-Tags veröffentlichen; Compose auf festen Tag oder Digest statt `latest` mit `pull_policy: always` umstellen.
- **Abnahme:** Ein Push auf `main` ändert die Produktion nicht ohne bewusstes Update. Update- und Rollback-Ablauf inklusive Backup (T06) ist in `SETUP.md` beschrieben.



## P1: Security-Fixes aus dem Security-Review

Die folgenden Aufgaben beziehen sich auf SEC-01 bis SEC-05 in [FINDINGS.md](FINDINGS.md). Die Befunde wurden am 11.12.2026 erneut gegen den aktuellen Quellcode geprüft. Das ist keine Prüfung der produktiven Proxy-/Firewall-Konfiguration.

### T36: EPUB-Assets vom App-Origin isolieren (SEC-01)
Priorität: P1

- [ ] Aktive EPUB-Inhalte wie HTML, XHTML und JavaScript nicht unverändert unter dem Origin der Anwendung ausliefern.
- [ ] Benötigte Bild- und Schriftressourcen anhand einer engen Allowlist und tatsächlicher Dateiinhalte validieren; SVG nur nach sicherer Sanitization oder gar nicht ausliefern.
- [ ] Falls Originaldokumente benötigt werden, sie von einem separaten Origin ohne App-Sitzung ausliefern oder in einer restriktiven Sandbox darstellen.
- [ ] Für Asset-Antworten sichere MIME-Typen und geeignete Header setzen; keine pauschale öffentliche Cache-Freigabe für geschützte Inhalte.
- [ ] Tests für HTML, XHTML, JavaScript, SVG, MIME-Spoofing und direkte Asset-Aufrufe ergänzen.
- **Bereiche:** `src/reader.rs`, `src/api/extra.rs`, `web/js/reader.js`, gegebenenfalls Deployment-Konfiguration.
- **Abnahme:** Ein manipuliertes EPUB kann keinen Code im App-Origin ausführen und keine authentifizierten API-Aktionen im Namen des Lesers auslösen. Erlaubte Bilder und Schriftarten funktionieren weiterhin. Tests belegen, dass aktive Inhalte blockiert oder isoliert sind.

### T37: Authelia-Header und Backend-Zugriff absichern (SEC-02)
Priorität: P1

- [ ] Backend-Port in der Standard-Compose-Konfiguration nicht öffentlich veröffentlichen; Zugriff ausschließlich über ein dediziertes Proxy-Netz oder explizit auf Loopback begrenzen.
- [ ] `TRUSTED_PROXIES` auf die konkrete Proxy-Adresse bzw. das kleinstmögliche dedizierte Netz begrenzen; breite private Netze als Standard vermeiden.
- [ ] Im Modus `AUTH_MODE=authelia` eine leere oder ungültige Vertrauenskonfiguration beim Start ablehnen.
- [ ] Sicherstellen, dass der Reverse Proxy eingehende Identitätsheader entfernt und ausschließlich die von Authelia bestätigten Werte neu setzt.
- [ ] Tests für erlaubte und nicht erlaubte Quelladressen, leere Proxy-Liste, gefälschte Header und Admin-Identität ergänzen.
- **Bereiche:** `src/auth.rs`, `src/config.rs`, `docker-compose.yml`, `SETUP.md`, `tests/`.
- **Abnahme:** Ein direkter Backend-Aufruf kann keine Identität vorgeben. Im Authelia-Modus startet die Anwendung nicht mit fehlender Proxy-Vertrauensgrenze. Der dokumentierte Proxy-Zugriff funktioniert weiterhin.

### T38: Private Bücher profilübergreifend einheitlich behandeln (SEC-03)
Priorität: P1

- [ ] Verbindliche Semantik festlegen: Eine private Markierung eines Nutzers darf nicht durch ein anderes öffentliches Profil desselben globalen Buchdatensatzes umgangen werden.
- [ ] Eine zentrale Sichtbarkeitsregel für öffentliche Profil-Listen, Buchdetails, Reihen-Zusammenhänge und Cover verwenden.
- [ ] Prüfen, ob eine explizite nutzerbezogene Freigabe statt einer globalen Privat-Sperre fachlich gewollt ist; Datenmodell und UI müssen dieselbe Semantik abbilden.
- [ ] Regressionstests mit mindestens zwei Nutzern, privaten und öffentlichen Zuordnungen sowie anonymen Aufrufen ergänzen.
- **Bereiche:** `src/public.rs`, `src/books.rs`, API-Handler und Tests.
- **Abnahme:** Ein bei Nutzer A privates Buch erscheint weder in der öffentlichen Liste noch in Details oder Reihen von Nutzer B, sofern die festgelegte Freigaberegel dies nicht ausdrücklich erlaubt. Cover- und Metadaten-Endpunkte verhalten sich identisch.

### T39: SSRF-Schutz auf jede Redirect-Stufe ausweiten (SEC-04)
Priorität: P1

- [ ] Automatische Redirects deaktivieren oder jede Redirect-Stufe erneut vollständig validieren.
- [ ] Bei jedem Ziel Hostname, DNS-Auflösung und alle aufgelösten IPv4-/IPv6-Adressen gegen Loopback, private, Link-Local, ULA, nicht spezifizierte und sonstige reservierte Bereiche prüfen.
- [ ] DNS-Rebinding verhindern: Die geprüfte Zieladresse muss auch für den tatsächlichen Verbindungsaufbau maßgeblich sein.
- [ ] Redirects auf nicht-http(s)-Schemas und unerlaubte Ports ablehnen.
- [ ] Tests für Redirect-Ketten, Domainnamen mit internen DNS-Zielen, IPv4/IPv6, DNS-Wechsel und erlaubte öffentliche Ziele ergänzen.
- **Bereiche:** `src/net.rs`, HTTP-Client-Konfiguration in `src/state.rs`, alle Abrufpfade und Tests.
- **Abnahme:** Kein Redirect kann eine Anfrage auf interne oder lokale Dienste umlenken. Die Prüfung greift für Cover, Feeds und weitere URL-basierte Abrufe gleichermaßen.

### T40: Anna's-Archive-Mitgliedsschlüssel nur an explizit erlaubte Hosts senden (SEC-05)
Priorität: P1

- [ ] Authentifizierte Member-API-Aufrufe ausschließlich an administrativ konfigurierte und validierte Hosts senden.
- [ ] Automatisch aus Wikipedia ermittelte Mirrors nur für nicht authentifizierte Abrufe verwenden.
- [ ] Bei authentifizierten Aufrufen keine automatische Weiterleitung zulassen; Zugangsdaten und Cookies niemals hostübergreifend weitergeben.
- [ ] Fehler, Debug-Ausgaben und Tracing auf versehentlich enthaltene Schlüssel, Cookies oder vollständige URLs mit Secrets prüfen.
- [ ] Tests mit manipulierten Mirror-Listen, fremden Hosts und Redirect-Antworten ergänzen.
- **Bereiche:** `src/providers/annas.rs`, `src/config.rs`, `.env.example`, Dokumentation und Tests.
- **Abnahme:** Der Mitgliedsschlüssel verlässt den Prozess ausschließlich zu einem explizit konfigurierten Host. Dynamisch entdeckte Mirrors können keine Zugangsdaten erhalten. Redirects und Fehlerpfade legen keine Secrets offen.

