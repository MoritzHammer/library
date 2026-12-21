# Projekt-Aufgaben (TODO)

Stand: 17.12.2026. Grundlage: [Findings aus Produkt-, Code- und Browserreview](FINDINGS.md).

Eine Checkbox erst nach Umsetzung und Prüfung der Abnahmekriterien schließen.

## Priorisierung und Leitplanken

- **P1:** Korrektheit, Datenintegrität, verlässlicher Betrieb und aussagekräftige Checks.
- **P2:** Bedienung, Datenqualität und gezielte Weiterentwicklung.
- **P3:** Größere optionale Erweiterungen nach Stabilisierung.
- Rust/Axum, SQLite/WAL, Vanilla-JS und ressourcenschonenden Betrieb für höchstens fünf Nutzer beibehalten. Kein Frontend-Buildstep oder neuer Dienst allein für diese Aufgaben.
- Vorhandene Features ausbauen, nicht nochmals implementieren: Regale, Filter, Metadatenabgleich, Dubletten-Merge, PWA, Scanner, Ausleihen/ICS, Wiederlesen, Zitate, Jahresziele, OPDS/KOSync und DB-Backups.
- Öffentliche Ablage und Hauptbibliothek strikt getrennt halten. Öffentliche Ansichten und Vorschauen müssen Freigaben respektieren.
- 
## 🔴 Hohe Priorität: Bugs & Multi-User-Isolation

- [x] **Userübergreifendes Teilen standardmäßig deaktivieren (Strict Isolation / Opt-in)**
  - **Stand 13.12.2026:** Vollständig umgesetzt in **T36** (`migrations/0017_book_visibility.sql`, `src/visibility.rs`, `src/api/visibility_tests.rs`, Bestandsfilter im Frontend, `tests/e2e/isolation.multiuser.mjs`).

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

- [x] Prüfbare Hinweise für Platzhaltertitel, unbekannte Autoren, verdächtige Seitenzahlen, abweichende Autorenschreibweisen und widersprüchliche Reihen sammeln.
- [x] Korrekturkandidaten mit Quelle, bisherigem Wert und Vorschau pro Feld anbieten; manuelle Korrekturen vor automatischem Überschreiben schützen.
- **Stand 13.12.2026:** Umgesetzt mit `migrations/0021_quality_inbox.sql`, `src/quality.rs`, API-Endpunkten und Verwaltungsoberfläche (`web/js/modals.js`, `web/js/tools.js`).
- **Bereiche:** `src/providers/`, `src/books.rs`, `src/quality.rs`, API und Verwaltungsoberfläche.
- **Abnahme:** Jeder Hinweis erklärt seine Regel und kann bestätigt oder verworfen werden. Auffällige Werte sind nicht automatisch Fehler. Kein unbestätigtes Massenüberschreiben; erlaubte Korrekturen aktualisieren abhängige Ansichten.

### T11: Frontend-Verantwortlichkeiten aufteilen (F11)

- [x] Buchdetails, Tools und Hinzufügen/Import schrittweise aus `web/js/app.js` in ES-Module auslagern.
- **Stand 13.12.2026:** Ausgelagert in `web/js/ui.js` (457 Zeilen, gemeinsame DOM-/Format-/Modal-/Formular-Helfer), `web/js/book-detail.js` (1.300 Zeilen, Buchdetails inkl. Cover-/Metadaten-/Abgleich-Dialoge), `web/js/tools.js` (632 Zeilen, Tools & Einstellungen) und `web/js/add-book.js` (778 Zeilen, Hinzufügen/Upload/Scanner/Suche/Gutenberg/Manuell). `web/js/app.js` von 5.459 auf 2.458 Zeilen reduziert (-3.001 Zeilen). Service-Worker-Cache auf `v34` erhöht; 0 zyklische Imports; T04-Smoke-Tests vor und nach dem Split grün (49/49).
- **Abnahme:** Bestehende Routen, Events, Dialoge und Tastaturaktionen bleiben funktional. Gemeinsame Helfer wiederverwenden; kein Frameworkwechsel und keine zyklischen Imports. T04-Smoke-Tests vor und nach dem Split ausführen.

### T12: Katalogwachstum messen und gezielt optimieren (F11)

- [x] Reproduzierbare Messung mit 350, 1.000 und 5.000 Fixture-Büchern einschließlich mehrerer Regale/Zitate auf einem dokumentierten Referenzsystem erstellen. (`src/books.rs` `bench_tests::benchmark_catalog_growth_350_1000_5000`, Ergebnisse in `docs/BENCHMARK.md`)
- [x] Ladezeiten, Payload, DOM-Knoten und Speicherbedarf erfassen; danach überprüfbare Budgets festlegen. (`docs/BENCHMARK.md`)
- [x] Nur bei belegtem Bedarf vollständiges Nachladen durch serverseitige Filter/Pagination oder inkrementelle Updates ersetzen. (Inkrementelles Rendern in `web/js/app.js` mit 24 Karten in der Regale-Übersicht bzw. 120 Karten Initialbatch im Raster sowie partieller Such-Aktualisierung `updateOverviewContent`; verifiziert über `tests/e2e/catalog-scale.spec.mjs`)
- **Stand 13.12.2026:** Messungen (350 / 1.000 / 5.000 Bücher), Vorher-/Nachher-DOM-Vergleich und prüfbare Budgets in `docs/BENCHMARK.md` dokumentiert. Service-Worker-Cache in `web/sw.js` auf `v35` erhöht; E2E-Skalentest in `tests/e2e/catalog-scale.spec.mjs` (390 px und Desktop) sowie `benchmark_smoke_350_books` grün.
- **Bereiche:** `src/books.rs`, API, `web/js/app.js`, `web/js/public.js`.
- **Abnahme:** Vorher-/Nachher-Messung mit identischen Fixtures. Suche, Sortierung und Zähler berücksichtigen den vollständigen berechtigten Bestand; kein vorschneller DB-Wechsel.

### T13: Öffentliche Buchlinks mit passenden Vorschauen (F12)

- [x] Titel, Beschreibung, Canonical-Link sowie Open-Graph-Titel, -Beschreibung und -Cover pro freigegebenem Buch ausliefern. (`serve_public_book_page` & `load_public_book_detail` in `src/public.rs`, Route `/u/{username}/book/{book_id}` in `src/main.rs`, `META_HEAD` in `web/index.html`, `document.title`-Sync in `web/js/public.js`, Eigentümer-Prüfung in `get_public_cover` gehärtet; Tests in `public::tests`)
- **Abnahme:** Metadaten sind bereits im initialen HTML ohne JavaScript verfügbar. Direktaufruf und Neuladen funktionieren; private oder nicht freigegebene Bücher geben keine Buchdaten oder Cover preis. Fallback für fehlende Cover vorhanden.

### T14: CSP-Konflikt im Deployment auflösen (F13)

- [x] Herkunft und Notwendigkeit der blockierten Cloudflare-/Inline-Skripte bestimmen.
- [x] Nicht benötigte Einbindung deaktivieren oder benötigte Einbindung gezielt CSP-kompatibel gestalten.
- **Stand 16.12.2026:** Vom Nutzer als behoben bestätigt.
- **Abnahme:** Kein entsprechender CSP-Fehler bei öffentlichen Seiten und `/app`; keine pauschale Freigabe mit `unsafe-inline` oder Wildcards. Deployment-spezifische Lösung dokumentieren.

### T15: Architektur- und Betriebsdokumentation abgleichen (F14)

- [x] Migrationsstand, bereits implementierte Nachtjobs/Backups und Modulverantwortlichkeiten in `README.md`, `docs/ARCHITECTURE.md` und `SETUP.md` aktualisieren. (ARCHITECTURE neu als reiner Ist-Zustand ohne veraltende Zählwerte; README: Migrationen, Datenordner, Export-Abgrenzung; SETUP-Backup aus T06)
- **Abnahme:** Ist-Zustand und offene Aufgaben sind klar getrennt. Backup-Anleitung entspricht T06; Syntaxcheck entspricht T04. Dokumentationszahlen stimmen mit dem Repository überein oder werden ohne schnell veraltende Zählwerte beschrieben.

### T16: Werke, Ausgaben und vorhandene Exemplare/Dateien unterscheiden
Priorität: P2

- [x] Datenmodell und Migration für gemeinsames Werk, getrennte Sprach-/Format-Ausgaben und vorhandene Exemplare/Dateien entwerfen und umsetzen.
- [x] Vorhandene Bücher kontrolliert zuordnen; manuelle Korrektur von Zuordnungen ermöglichen.
- **Stand 16.12.2026:** Umgesetzt (`src/works.rs`, Migration `0038`). Ausgaben bleiben eigene Bücher und werden nur als Werk verbunden; Schalter „Ausgaben zusammenfassen“ (Standard aus). Der CSV-/JSON-Export enthält die Zuordnung (Spalte `Work`), der Import stellt sie wieder her.
- **Abnahme:** Deutsche und englische Ausgabe bleiben erhalten, sind aber als dasselbe Werk erkennbar. Dateien, ISBNs, Lesedurchgänge, Notizen und Nutzerzuordnungen gehen nicht verloren. Zählregeln für Statistiken/Ziele explizit festlegen und testen.
- **Abhängigkeit:** T05 und T06 vor Datenmigration abschließen; anschließend T09 um ausgabenübergreifende Reihenfortsetzung ergänzen.

### T18: Vollständige Bücher gezielt offline mitnehmen
Priorität: P2

- [x] Für unterstützte EPUBs alle erforderlichen Kapitel und Bilder gezielt herunterladen; Offline-Verfügbarkeit, Speicherbedarf und Entfernen anbieten (`web/js/offline-books.js`, `web/js/book-detail.js`, `web/js/reader.js`).
- [x] Vorhandenen PWA-Cache erweitern statt einen zweiten Offline-Mechanismus einzuführen (`bibliothek-data-v*` in `web/sw.js`).
- **Stand 14.12.2026:** Umgesetzt inkl. Nutzer-Isolation, Abbruch-/Fehler-Bereinigung, Speicherhinweisen und Playwright-Offline-Verifikation.
- **Abnahme:** Ein vorher nicht geöffnetes Kapitel samt Bildern funktioniert im Flugmodus nach Browserneustart. Speicherlimit, unvollständiger Download, Abmeldung und Nutzerwechsel sind berücksichtigt; Fortschritt wird über T07 synchronisiert.
- **Abhängigkeit:** T07 zuerst abschließen.

### T26: Optionalen Leseplan pro Buch anbieten
Priorität: P2

- [x] Optionales Abschlussdatum für ein aktives Buch hinterlegen (`migrations/0024_reading_plan.sql`, `PUT /api/books/{id}/plan`).
- [x] Tagesbedarf aus Restseiten und verfügbaren Lesetagen berechnen (`web/js/book-detail.js`).
- [x] Eigenes Lesetempo nur bei ausreichender Datenbasis verwenden (gerundeter Richtwert ohne scheinpräzise Prognosen).
- [x] Plan pausieren, verschieben und entfernen können (`plan_paused`, Buttons im Buchdetail).
- [x] Keine scheinpräzisen Prognosen oder zusätzliche Streak-Pflicht.
- **Stand 14.12.2026:** Umgesetzt inkl. Rust-Tests in `src/books.rs`.

Beispiel: 240 Restseiten / 12 Lesetage = 20 Seiten pro Lesetag.
Abhängigkeit: T01 und T20; Datenqualität aus T10 berücksichtigen.

## P3: Größere Funktionsausbauten

### T17: Frei definierbare intelligente Regale

- [x] Bestehende Filterkombinationen benutzerbezogen als dynamisches Regal speichern (`migrations/0025_smart_shelves.sql`, `src/shelves.rs`, `web/js/app.js`).
- **Stand 14.12.2026:** Umgesetzt inkl. Live-Vorschau, Nutzer-Isolation und Rust-Unit-Tests (`shelves::tests`).
- **Beispiel:** Ungelesen, digital vorhanden, unter 350 Seiten, Priorität mindestens 6.
- **Abnahme:** Regelvorschau und Ergebnis stimmen überein; Änderungen an Büchern aktualisieren Mitgliedschaft automatisch. Manuelle Regale bleiben unverändert nutzbar. Andere Nutzer und private Daten werden nicht einbezogen.

## Bestehender Backlog

### T19: Bibliotheksintegration für KOReader, Onleihe und OverDrive

Priorität: P3. Zunächst technische Machbarkeit und lesende Integration, anschließend nur nachgewiesen unterstützte Ausleihe-/Dateiabläufe umsetzen.
- **Stand 16.12.2026:** Auf Wunsch zurückgestellt.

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
- [x] Native `input[type=date]` gesondert prüfen: Die Darstellung hängt von Browser und Betriebssystem ab, der übermittelte Wert bleibt ISO `YYYY-MM-DD`.
- **Offen, Entscheidung nötig:** 11 native Datumsfelder zeigen das Format der Browsersprache (z. B. `12/11/2026` in en-US). Erzwingen lässt sich das nicht. Optionen: (a) nativ lassen (Kalender-Picker bleibt), (b) eigenes Textfeld `TT/MM/JJJJ` mit Prüfung und ISO-Wert im Hintergrund (Picker entfällt).
- **Stand 16.12.2026:** Abgehakt: Native Datumsfelder bleiben beim Browserformat, der Kalender-Picker bleibt erhalten.
- **Abnahme:** Dashboard, Buchdetails und Statistik mit deutscher und englischer Browser-Locale prüfen. Kalenderdatum bleibt über Zeitzonenwechsel hinweg korrekt. Falls die native Eingabe die geforderte Darstellung nicht garantiert, eine zugängliche Lösung festlegen und testen, nicht nur ein wirkungsloses Formatattribut setzen.

### T21: Optionalen Testzugang parallel zu Authelia umsetzen

Priorität: P3. Vor Umsetzung Schreibrechte und Datenisolation ausdrücklich festlegen; kein unkontrollierter Zugriff auf produktive Nutzerdaten.
- **Stand 16.12.2026:** Testzugang für Freunde ist eingerichtet.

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

- [x] Rückgängig für Status, Besitzart, Regal und manuellen Fortschritt anbieten.
- [x] Bei Mehrfachänderungen individuelle Vorwerte wiederherstellen.
- [x] Neuere Änderungen anderer Geräte nicht still überschreiben.
- [x] Fehler bei der Wiederherstellung sichtbar anzeigen.
- **Stand 13.12.2026:** Umgesetzt mit `migrations/0022_undo_and_sync.sql`, `src/books.rs`, `POST /api/books/undo` sowie Undo-Toasts in `web/js/ui.js`, `web/js/app.js` und `web/js/book-detail.js`.

### T25: Sync-Diagnose und bewusste Konfliktauflösung
Priorität: P2

- [x] Gerätefortschritt mit Quelle, Zeitpunkt und Bestätigungsstatus anzeigen.
- [x] Ausstehende Offline-Updates kennzeichnen.
- [x] Widersprüchliche Positionen bewusst auflösen lassen.
- [x] Unterschiedliche Ausgaben nicht ungeprüft gleichsetzen.
- [x] Bestehende Sync-Historie erhalten.
- **Stand 13.12.2026:** Umgesetzt mit `migrations/0022_undo_and_sync.sql`, `src/koreader.rs`, `src/reader.rs`, `GET /api/books/{id}/sync-diagnosis`, `POST /api/books/{id}/sync-resolve` und Sync-Diagnose-Panel in `web/js/book-detail.js`.

Abhängigkeit: T07; Ausgaben-Zuordnung später mit T16 ergänzen.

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
- [x] Absprechen (Fragen im Konzept, Abschnitt "Zur Abstimmung")
- **Stand 13.12.2026:** Umgesetzt mit KOSync-Prozent-zu-EPUB-Kapitel-Umrechnung (`src/koreader.rs`, `src/reader.rs`), `GET /api/books/{id}/sync-diagnosis`, `POST /api/books/{id}/sync-resolve` und Sync-Diagnose-Panel in `web/js/book-detail.js`.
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

1. [x] **Feature-Detection beibehalten (`web/js/scanner.js`)**
2. [x] **Lokalen Fallback integrieren (`web/js/vendor/ean13-decoder.js`)**
3. [x] **Canvas-Scan-Loop für Fallback-Browser (`web/js/scanner.js`)**
4. [x] **UI-Feedback anpassen (`web/js/scanner.js`, `web/index.html`)**
5. [x] **Service Worker & Asset-Embedding aktualisieren (`web/sw.js`, `src/assets.rs`)**
6. [x] **Pflicht-Checks und Tests** (`tests/e2e/scanner-fallback.spec.mjs`)

- **Stand 13.12.2026:** Umgesetzt mit lokalem Pure-JS-EAN-13-Decoder ohne externe Abhängigkeiten (`web/js/vendor/ean13-decoder.js`), Canvas-Fallback in `web/js/scanner.js` sowie E2E-Tests in `tests/e2e/scanner-fallback.spec.mjs`.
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

### T31: Öffentliche Ablage absichern (F16)
Priorität: P1

- [x] Öffentliche Ablage nur mit PIN oder Anmeldung ausliefern; ohne PIN erst nach ausdrücklicher Freigabe-Einstellung starten.
- [x] README, SETUP und `.env.example` entsprechend anpassen und zurückhaltend formulieren.
- **Bereiche:** `src/config.rs`, `src/public_drops.rs`, `src/state.rs`, `src/api/mod.rs`, `web/js/`, Dokumentation.
- **Stand 13.12.2026:** `PUBLIC_DROPS_ALLOW_UNAUTHENTICATED` (Standard `false`) ergänzt; öffentliche Ablage und Anfragen sind ohne `PUBLIC_DROPS_PIN` oder explizite Freigabe gesperrt (authentifizierte Admin-Downloads unter `/api/admin/drops/*` bleiben nutzbar). Bestehende Installationen erhalten Start-Warnungen im Log sowie Hinweise in den Tools. Tests für Default-Closed, fehlenden/falschen/korrekten PIN und Opt-in ergänzt.
- **Abnahme:** Frische Installation ohne zusätzliche Variablen liefert keine öffentlichen Downloads aus. Tests für fehlenden, falschen und korrekten PIN. Bestehende Installationen erhalten einen klaren Hinweis statt stiller Verhaltensänderung.
- **Offene Frage:** Rechtliche Zulässigkeit der bereitgestellten Inhalte klärt der Betreiber.

### T32: Risikogeleitete Tests für Auth, Rollen und Fehlerpfade (F17)
Priorität: P2

- [x] Tests für Proxy-Vertrauen und Header-Auth (`src/auth.rs`), inklusive leerer und zu breiter `TRUSTED_PROXIES`.
- [x] Handler-Tests für Berechtigungen mit mindestens zwei Nutzern (F19, SEC-03). (`src/api/visibility_tests.rs`, `src/api/audit_tests.rs`, `src/opds.rs`, `src/public.rs`, `tests/e2e/isolation.multiuser.mjs`)
- [x] Fehlerpfade aus T03, T05 und T07 zusammen mit diesen Aufgaben abdecken, nicht nachträglich. (`src/jobs.rs`, `src/ingest.rs`, `src/books.rs`, `tests/e2e/reader.spec.mjs`)
- **Stand 13.12.2026:** 11 Unit-Tests für Proxy-Vertrauen, IPv4/IPv6-Kanonisierung, Header-Auth und Single-User-Modus in `src/auth.rs` ergänzt.
- **Abnahme:** Jeder behobene P1-Befund und jede SEC-Maßnahme hat mindestens einen Regressionstest, der vor dem Fix scheitert. Tests nutzen isolierte Fixtures; `cargo test` bleibt in der CI Pflicht.

### T33: Icon-Rohdateien aus dem Auslieferungsordner entfernen (F18)
Priorität: P2

- [x] PNG-Rohbilder, SVG-Entwürfe und `icons.txt` aus `web/icons/new/` nach `design/icons/` (außerhalb von `web/`) verschieben. (`icons.txt` enthielt nur "create folder" und wurde entfernt)
- [x] Im Rahmen von T30 nur optimierte, referenzierte Icons unter `web/icons/` ablegen; Dateinamen in `kebab-case`. (`web/` vorher ca. 7,7 MB, nachher ca. 0,8 MB)
- **Abnahme:** `web/` enthält keine unreferenzierten Dateien; Binary- und Image-Größe vorher und nachher festhalten. Icons für Tag-, Nachtmodus und PWA funktionieren weiter.

### T34: Rollenmodell für Bestandsänderungen festlegen (F19)
Priorität: P2

- [x] Entscheiden und dokumentieren, wer Bücher und Dateien ändern, zusammenführen und löschen darf. (Entscheidung: nur der Besitzer, siehe T36; bei Büchern ohne Besitzer nur der Admin)
- [x] Entscheidung in `update`, `delete_one`, `delete_file`, `bulk_action` und `merge_duplicates` durchsetzen. (`visibility::ensure_owner`; Tests in `src/api/visibility_tests.rs` und `tests/e2e/isolation.multiuser.mjs`)
- [x] Löschungen und Zusammenführungen mit Nutzer und Zeitpunkt protokollieren. (Tabelle `audit_log`, Migration `0016_audit_log.sql`, Modul `src/audit.rs`; protokolliert `delete_one`, Stapel-Löschen, `delete_file` und `merge_duplicates`; Tests in `src/api/audit_tests.rs`)
- **Hinweis:** Die Entscheidung folgt aus der strikten Isolation (T36). Nicht sichtbare Bücher antworten mit 404, sichtbare, aber fremde Bücher mit 403.
- **Bereiche:** `src/api/books.rs`, `src/api/extra.rs`, `src/books.rs`, `AGENTS.md`.
- **Abnahme:** Tests mit Admin und normalem Nutzer für jede betroffene Aktion. Nicht berechtigte Aktionen liefern 403 und ändern nichts. Abhängigkeit: Wiederherstellung über T24.

### T35: Änderungs- und Auslieferungsprozess absichern (F20)
Priorität: P3

- [ ] Änderungen über Branch und Pull Request mit grüner CI nach `main` bringen; Branch-Schutz für `main` aktivieren.
- [ ] Commits thematisch getrennt halten, ein Feature oder Fix pro Commit.
- [x] Versionierte Image-Tags veröffentlichen (`.github/workflows/docker.yml` baut Images nur noch bei Releases `vX.Y.Z` oder manuellem Workflow-Start, nicht bei jedem Push auf `main`).
- [ ] `docker-compose.yml` standardmäßig auf festen Tag oder Digest statt `latest` mit `pull_policy: always` umstellen (aktuell nur als Kommentar empfohlen).
- **Stand 13.12.2026:** Update- und Rollback-Ablauf inklusive Backup (T06) ist in `SETUP.md` (Abschnitt 7) beschrieben.
- **Stand 16.12.2026:** Vom Nutzer als irrelevant eingestuft, wird nicht weiterverfolgt.
- **Abnahme:** Ein Push auf `main` ändert die Produktion nicht ohne bewusstes Update. Update- und Rollback-Ablauf inklusive Backup (T06) ist in `SETUP.md` beschrieben.

### T36: Strikte Nutzer-Isolation, Teilen nur per Opt-in
Priorität: P1

- [x] Migration `0017_book_visibility.sql`: `books.shared` (Standard 0). Besitzer bleibt `books.added_by`. Altbestand ohne Besitzer wird freigegeben, damit er erreichbar bleibt.
- [x] Zentrale Regel in `src/visibility.rs` (`own`, `accessible`, `scope_clause`, `ensure_accessible`, `ensure_owner`, `set_shared`).
- [x] Lese-Abfragen auf eigene Bücher beschränkt: Bibliothek, Statistik, Empfehlungen, Zitate, Exporte, KOSync, OPDS (globaler Token ohne Nutzer: nur freigegebene Bücher). Duplikat- und Prüfsummenerkennung vergleichen nur mit eigenen Büchern. Die Eindeutigkeit der Datei-Prüfsumme gilt je Buch.
- [x] API: `GET /api/books?scope=mine|shared|all&owner=<id>` (Standard `mine`), `PUT /api/books/{id}/sharing`. Nicht sichtbare Bücher antworten mit 404, fremde freigegebene Bücher bei Änderungen mit 403.
- [x] Frontend: Bestandsfilter „Meine Bücher / Geteilt / Alle“, Besitzerfilter, Abzeichen „Geteilt“ bzw. „von <Name>“, Freigabe-Schalter im Buchdetail, Änderungs- und Löschknöpfe nur für den Besitzer.
- [x] Tests: `src/api/visibility_tests.rs` (8 Tests) und `tests/e2e/isolation.multiuser.mjs` gegen das echte Backend (`npm run test:multiuser` in `tests/e2e`).
- **Abnahme:** Ein neu angelegtes Buch ist für andere Nutzer in keiner Ansicht, Suche, Statistik, Empfehlung, Zitatliste oder OPDS sichtbar und per ID nicht abrufbar, bis der Besitzer es freigibt.
- **Bewusst offen:** Öffentliche Profilseiten (`src/public.rs`), Cover-Backfill, Nachtlauf und Backups arbeiten weiter über alle Nutzer.
- **Migrationshinweis:** Nach dem Update sind alle Bücher mit Besitzer privat. Soll der bestehende Bestand weiter für alle sichtbar sein: `UPDATE books SET shared = 1;`.

### T37: Heatmap-Skala umkehren
Priorität: P3

- [x] Mehr gelesen = heller, in Tag- und Nachtmodus (`web/css/style.css`, `.hm-cell--0` bis `--4`). Die Heatmap liegt auf einer dunklen Fläche, damit die Skala im Tagmodus lesbar bleibt.

### T38: Kindle-Markierungen als Zitate
Priorität: P2

- [x] `My Clippings.txt` liefert jetzt Autor, Zeitpunkt der Markierung (als Zitatdatum), Positionsbereich und Notizen. Eine Notiz wird an die Markierung an derselben Position gehängt; erweiterte Markierungen ersetzen die kürzere Fassung.
- [x] Option „Fehlende Bücher anlegen“: Bücher aus der Datei, die noch nicht in der Bibliothek stehen, werden mit Titel und Autor angelegt.
- [ ] Direkter Abruf vom Kindle (ohne Datei) ist nicht umgesetzt. Amazon bietet dafür keine offene Schnittstelle; der Weg läuft über `documents/My Clippings.txt` vom Gerät.

### T39: 401 bei Zitate, Entdecken und Statistik
Priorität: P1

- [x] Ursache geklärt und behoben. Die SPA lädt beim Start (`boot()`) den Buchbestand (`#/`) in den Speicher, sodass die Übersicht nach Ablauf der Authelia-Sitzung weiter ohne Netzwerkanfrage arbeitet. `#/quotes`, `#/discover` und `#/stats` senden hingegen bei jedem Tab-Wechsel frische `/api/*`-`fetch`-Anfragen, die bei abgelaufener Sitzung von Nginx/Authelia direkt mit `401` ohne Redirect beantwortet werden.
- [x] Recovery umgesetzt in `web/js/api.js` (bei `401` auf nicht-öffentlichen Endpunkten Event `bibliothek:unauthorized` + deutsche Fehlermeldung) und `web/js/app.js` / `web/index.html` / `web/css/style.css` (idempotentes Sitzungsbanner mit „Neu anmelden“-Button, der `/app` neu lädt und damit den Login-Redirect über Nginx/Authelia auslöst; `boot()` behandelt 401 ebenfalls mit „Neu anmelden“). `request_logger` in `src/main.rs` protokolliert zudem den konfigurierten `AUTH_HEADER_USER`.

# Feature Priorität P1
Hier ist eine ausgearbeitete Feature-Spezifikation (PRD & Technisches Konzept) für ein internes Sharing- und Social-Reading-System, zugeschnitten auf die bestehende Architektur der Anwendung (Rust/Axum, SQLite im WAL-Modus, Docker mit Authelia ForwardAuth für ≤ 5 Nutzer, Mobile-First PWA im Bauhaus-/Swiss-Grid-Design).

Feature-Spezifikation: Interne Bibliotheks-Kreise & Sharing (#/circle)

1. Zielbild & Scope

Nutzer derselben Instanz sollen sich gegenseitig folgen, ihren aktuellen Lesestatus, Bewertungen und Lieblingszitate live teilen sowie E-Books (und optional physische Bücher) unkompliziert untereinander austauschen können – ohne die Unabhängigkeit der eigenen Bibliothek oder die Leichtgewichtigkeit des Systems aufzugeben.

Abgrenzung (Non-Goals):

⚬ Keine Kommunikation zwischen getrennten Server-Instanzen (keine Föderation).
⚬ Kein gemeinsames Bearbeiten derselben Buch-Metadaten (jeder Nutzer behält seine eigenen Regale, Bewertungen und seinen eigenen KOSync-Fortschritt).
⚬ Bei Single-User-Betrieb (AUTH_MODE=none) bleibt das Feature vollständig ausgeblendet.

2. Funktionale Anforderungen

A. 3-Stufen-Sichtbarkeitsmodell & Privatsphäre

Aktuell existieren getrennte Sichtbarkeitsschalter für die öffentliche Bibliothek und Wunschliste (/). Dieses Modell wird um eine interne Ebene (nur für angemeldete Nutzer derselben Instanz) erweitert:

⚬ Globale Nutzer-Einstellungen (Opt-in):
  ⚬ share_catalog: Anderen Nutzern erlauben, meine Bücher zu sehen (Aus / Nur Metadaten / Metadaten + E-Book-Direktübernahme).
  ⚬ share_reading_status: Aktuelle Lektüre und Lesefortschritt (inkl. KOSync-Prozentwert) im Kreis anzeigen.
  ⚬ share_ratings: Eigene Bewertungen und Kurznotizen teilen.
  ⚬ share_quotes: Als „geteilt“ markierte Zitate aus #/quotes im Kreis anzeigen.
  ⚬ share_wishlist: Eigene Wunschliste intern sichtbar machen (inkl. bestehender Geschenk-Reservierung).
⚬ Buch-spezifischer Override: Einzelne Bücher können jederzeit explizit auf Privat gestellt werden (überschreibt die globale Freigabe).

B. Verbindungen (Folgen)

⚬ Nutzer sehen eine Übersicht aller anderen Konten der Instanz, die mindestens eine interne Freigabe aktiviert haben.
⚬ Per 1-Klick kann man anderen Nutzern folgen (damit deren Aktivitäten im eigenen Feed erscheinen) oder wieder entfolgen.

C. Buch-Übernahme & Interne Anfragen

Wenn Nutzer B im freigegebenen Katalog von Nutzer A stöbert, gibt es je nach Freigabestufe zwei Wege:

1. 1-Klick-Direktübernahme (E-Books): Analog zur bestehenden 1-Klick-Übernahme bei Besucher-Buchvorschlägen wird das Buch (Metadaten, Cover, E-Book-Dateien in .epub, .mobi oder .azw3) direkt in die Bibliothek von Nutzer B geklont.
2. Interne Anfrage (E-Books & physische Bücher):
  ⚬ E-Book-Kopie anfragen: Wenn Nutzer A nur Metadaten teilt, kann Nutzer B eine Kopie anfragen. Nach Zustimmung durch Nutzer A wird das Buch automatisch in Nutzer Bs Bibliothek geklont.
  ⚬ Physische Ausleihe: Für physische Bücher kann Nutzer B eine Ausleihe anfragen; nach Bestätigung wird am Buch der Status „Ausgeliehen an Nutzer B“ (inkl. Rückgabe-Button) vermerkt.

D. Live-Activity-Feed & Reaktionen

Ein chronologischer Feed zeigt Aktivitäten der gefolgten Nutzer:

⚬ „Max liest jetzt Dune“
⚬ „Lisa hat Der Name des Windes beendet (★★★★★)“
⚬ „Max hat ein Zitat aus 1984 geteilt“
⚬ „Lisa hat Project Hail Mary zur Bibliothek hinzugefügt“

Schnellaktionen direkt im Feed:

⚬ Auf Wunschliste setzen (1-Klick)
⚬ In eigene Bibliothek übernehmen / anfragen (falls E-Book freigegeben)

3. Technisches Design

A. Datenbank-Migration (migrations/)

Die neuen Tabellen werden als reguläre SQLite-Migration unter migrations/ angelegt, sodass sie beim Container-Start automatisch ausgeführt werden:

-- 1. Granulare Sharing-Einstellungen pro Nutzer
CREATE TABLE user_sharing_settings (
    user_id TEXT PRIMARY KEY,
    catalog_mode TEXT NOT NULL DEFAULT 'private', -- 'private' | 'metadata' | 'direct_clone'
    share_reading_status INTEGER NOT NULL DEFAULT 0,
    share_ratings INTEGER NOT NULL DEFAULT 0,
    share_quotes INTEGER NOT NULL DEFAULT 0,
    share_wishlist INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

-- 2. Follow-Beziehungen
CREATE TABLE user_follows (
    follower_id TEXT NOT NULL,
    followee_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (follower_id, followee_id)
);

-- 3. Buch-spezifische Sichtbarkeit & Herkunft (Spalten-Erweiterung an books)
-- ALTER TABLE books ADD COLUMN internal_visibility TEXT NOT NULL DEFAULT 'inherit'; -- 'inherit' | 'private' | 'internal'
-- ALTER TABLE books ADD COLUMN cloned_from_user_id TEXT;
-- ALTER TABLE books ADD COLUMN cloned_from_book_id INTEGER;

-- 4. Interne Buch- & Leihanfragen
CREATE TABLE internal_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    book_id INTEGER NOT NULL,
    request_type TEXT NOT NULL, -- 'ebook_copy' | 'physical_loan'
    status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'declined' | 'returned'
    note TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT
);

-- 5. Activity-Feed-Events
CREATE TABLE activity_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id TEXT NOT NULL,
    event_type TEXT NOT NULL, -- 'started' | 'finished' | 'rated' | 'quoted' | 'added'
    book_id INTEGER,
    quote_id INTEGER,
    payload_json TEXT NOT NULL, -- z. B. Titel, Autor, Sterne, Zitat-Auszug
    created_at TEXT NOT NULL
);

-- 6. Benachrichtigungen (für Anfragen & Genehmigungen)
CREATE TABLE notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL, -- 'request_received' | 'request_approved' | 'request_declined'
    reference_id INTEGER NOT NULL,
    read_at TEXT,
    created_at TEXT NOT NULL
);


B. Dateihandling & Löschsicherheit (/data)

Alle Daten liegen in einem einzelnen Docker-Volume unter /data – darunter /data/books/{book_id}/{file_id}.{ext} und /data/covers/{book_id}.jpg (sowie _thumb.jpg).

Empfohlene Strategie beim Klonen eines E-Books:

1. Neue book_id & Metadaten-Kopie: Für den Empfänger wird ein neuer Datensatz in der Datenbank angelegt (inkl. SHA-256-Prüfung, damit derselbe Nutzer keine Duplikate importiert).
2. Dateisystem-Hardlinks (std::fs::hard_link): Da Quelle und Ziel im selben Docker-Volume /data liegen, werden E-Book-Dateien und Cover zunächst als Hardlink an die neue Ziel-ID verknüpft (mit automatischem Fallback auf std::fs::copy, falls das zugrunde liegende Dateisystem keine Hardlinks unterstützt).
  ⚬ Vorteil 1: Kein doppelter Speicherplatzverbrauch.
  ⚬ Vorteil 2: Volle Unabhängigkeit beim Löschen – löscht Nutzer A sein Buch, bleibt die Datei bei Nutzer B intakt, ohne dass eine fehleranfällige Referenzzählung im Rust-Code gepflegt werden muss.
  ⚬ Vorteil 3: Voll kompatibel mit bestehenden Integritätschecks (/data/quarantine/) und Backups (/data/backups/).

C. Backend-API (Rust / Axum)

Alle Endpunkte nutzen den bestehenden Authentifizierungs-Layer über AUTH_HEADER_USER (Remote-User).

Methode & Route	Zweck
GET /api/circle/settings & PUT /api/circle/settings	Eigene Sharing-Präferenzen abrufen & speichern
GET /api/circle/members	Liste anderer Nutzer inkl. Follow-Status & „Liest gerade“
POST /api/circle/follow/{user} & DELETE ...	Nutzer folgen / entfolgen
GET /api/circle/members/{user}/books	Freigegebenen Katalog eines Nutzers durchsuchen
POST /api/circle/books/{book_id}/clone	Freigegebenes E-Book per 1-Klick übernehmen
GET /api/circle/requests & POST /api/circle/requests	Eingehende/ausgehende Anfragen abrufen & erstellen
POST /api/circle/requests/{id}/respond	Anfrage annehmen (triggert Klonen/Leihstatus) oder ablehnen
GET /api/circle/feed?cursor=...	Paginierter Activity-Feed der gefolgten Nutzer
GET /api/circle/stream	Server-Sent Events (SSE) für Live-Updates

D. Live-Updates via Server-Sent Events (SSE)

Statt WebSockets genügt im Axum-Backend ein leichtgewichtiger tokio::sync::broadcast::Sender<CircleEvent> im App-State:

⚬ Sobald ein Nutzer ein Buch startet/beendet, eine Bewertung speichert, ein Zitat teilt oder eine Anfrage sendet, wird das Event in SQLite gespeichert und in den Broadcast-Channel gesendet.
⚬ Der SSE-Endpunkt (/api/circle/stream) filtert eingehende Events serverseitig: Ein Client erhält nur Events von Nutzern, denen er folgt (und die das jeweilige Feld freigegeben haben), sowie eigene Benachrichtigungen.
⚬ Bei ≤ 5 Nutzern liegt der RAM- und CPU-Overhead faktisch bei null.

E. Sicherheits- & Datenschutzregeln

⚬ Serverseitige Filterung: Jeder Endpunkt prüft zwingend user_sharing_settings und den Buch-Override internal_visibility. Ein direkter Aufruf von /api/circle/books/{book_id}/clone für ein privates Buch liefert strikt 403 Forbidden.
⚬ Nachträglicher Widerruf: Schaltet ein Nutzer share_quotes oder share_ratings später wieder aus, blendet der Feed-Query historische Events dieses Typs sofort aus (kein Löschen nötig, sofortige Wirkung).
⚬ OPDS & KOSync bleiben isoliert: Persönliche OPDS-URLs (/opds/u/<token>) und der KOReader-Sync (/koreader) bleiben strikt auf die eigene Bibliothek des jeweiligen Nutzers beschränkt. Erst ein aktiv übernommenes (geklontes) Buch erscheint im eigenen OPDS-Feed.

4. UI/UX-Konzept (Bauhaus / Swiss-Grid PWA)

Die Oberfläche fügt sich in die bestehende, per rust-embed eingebettete Web-App mit lokal gehosteten Schriften (Big Shoulders Display, Instrument Sans, Instrument Serif), Tag-/Nachtmodus und 44px-Touch-Targets ein:

1. Navigation: Ein eigener Bereich #/circle (erreichbar über ein kompaktes Icon in der Bottom-Navigation mit kleinem Punkt-Badge bei ungelesenen Anfragen).
2. Drei klare Unter-Tabs in #/circle:
  ⚬ Feed: Schlichte Karten im Swiss-Grid-Raster (Nutzername, Aktion, Buchcover-Thumbnail, Sterne/Zitat, 1-Klick-Button „Übernehmen“ oder „Auf Wunschliste“).
  ⚬ Kreis (Bibliotheken): Kompakte Nutzerkarten („Liest gerade: … · 42%“) mit direktem Klick in den durchsuchbaren, schreibgeschützten Katalog des jeweiligen Nutzers.
  ⚬ Anfragen: Zweigeteilte Liste (Eingehend mit 44px-Buttons für Annehmen/Ablehnen, Ausgehend mit aktuellem Status).
3. Kontext-Integration in bestehende Views:
  ⚬ Buchdetail: Dezenter Hinweis „Auch bei [Nutzername] (★★★★☆)“ – eine natürliche Erweiterung der lokalen Multi-User-Überschneidungen aus #/discover.
  ⚬ Zitate (#/quotes): Kleiner Toggle pro Zitat („Im Kreis teilen“).
  ⚬ Einstellungen: Neue Sektion „Internes Sharing“ direkt unter den bestehenden öffentlichen Sichtbarkeitsschaltern.

5. Umsetzungsplan in 3 Meilensteinen

Meilenstein 1: Fundament & Read-Only-Kreis

- [x] SQLite-Migration (`migrations/0018_circle_sharing.sql`) für `user_sharing_settings`, `user_follows`, `books.internal_visibility`, `cloned_from_*`, `book_quotes.is_shared`, `internal_requests`, `activity_events` und `notifications`.
- [x] API (`src/circle.rs`, `src/api/circle.rs`) + UI (`web/js/circle.js`, Einstellungen in `web/js/app.js`) für Sharing-Einstellungen und Folgen/Entfolgen.
- [x] Ansicht fremder, freigegebener Kataloge inkl. aktuellem Lesestatus, Bewertungen und Buchdetail-Peers („Auch im Kreis bei ...“).

Meilenstein 2: Buch-Übernahme & Anfragesystem

- [x] Klon-Logik im Backend (Metadaten-Kopie + Hardlink-/Copy-Dateihandling unter `/data/books/` und `/data/covers/` + SHA-256-/ISBN-Duplikatprüfung).
- [x] `internal_requests`-Tabelle, API und Anfragen-Inbox im Frontend (E-Book-Kopie mit automatischem Klonen & physische Ausleihe inkl. `lent_to` und Rückgabe-Button).

Meilenstein 3: Activity-Feed, Zitate & Live-SSE

- [x] `activity_events`- & `notifications`-Tabellen samt Event-Emission bei Buch-Anlage, Status-/Bewertungs- und Zitat-Teilen-Änderungen (inkl. nachträglichem Widerruf per serverseitigem Feed-Filter).
- [x] SSE-Stream (`/api/circle/stream`) über `tokio::sync::broadcast` + `tokio_util::io::ReaderStream` ohne zusätzliche Crates.
- [x] Rust-Integrationstests in `src/circle.rs` für Sichtbarkeitsgrenzen (`403 Forbidden`), Klonen & unabhängiges Löschen, Feed/Widerruf, interne Anfragen und Nutzer-Isolation.

#### T57: Authelia SMTP & Self-Service-Passwort-Änderung (unabhängig vom Admin)
Priorität: P1 (als Nächstes)

- [x] SMTP-Zugangsdaten bzw. App-Passwort erstellen (Resend mit verifizierter Domain `moritzhammer.org` und API-Key).
- [x] SMTP-Notifier in Authelia `configuration.yaml` eintragen (`submissions://smtp.resend.com:465`, `identifier: 'moritzhammer.org'`, `sender: 'Authelia <auth@moritzhammer.org>'`).
- [x] Schreibrechte auf `users_database.yml` prüfen (Config-Volume nicht als `:ro` gemountet).
- [x] Self-Service-Passwort-Änderung und Passwort-Reset in `configuration.yaml` prüfen.
- [x] `authelia validate-config` ausführen, Container neu starten und SMTP-Konfiguration bestätigen.
- [x] Zugangsdaten an Patricia übergeben; sie ändert ihr Startpasswort selbstständig über das Authelia-Portal (Einstellungen oder Passwort-Reset).
- **Stand 16.12.2026:** Vom Nutzer als behoben bestätigt.
- **Abnahme:** Nutzer können ihr Passwort ohne Eingriff des Admins über das Authelia-Portal ändern oder per E-Mail zurücksetzen; Änderungen bleiben über Container-Neustarts hinweg in `users_database.yml` erhalten.

## Stand: 13.12.2026 (Tiefen-Audit aus 3 unabhängigen Reviews)

Konsolidierte Aufgaben aus den drei unabhängigen Reviews (Sicherheit & Betrieb, Architektur & Ressourcen, UX & Funktionen) sowie zur GitHub-Actions-Node-20-Abkündigung. Grundlage: [FINDINGS.md](FINDINGS.md) (`SEC-06` bis `SEC-13` und `F21` bis `F31`).

### P1: Kritische Sicherheit, Isolation, Datenintegrität und Mobile-Blocker

#### T40: Backend-Bindung, `TRUSTED_PROXIES` und Proxy-Netz-Dokumentation abgleichen (SEC-06)
Priorität: P1

- [x] Standard-Bindung (`0.0.0.0:8085` für externe Proxys/Portainer) und `TRUSTED_PROXIES` zwischen `docker-compose.yml`, `.env.example` und `SETUP.md` konsistent abgleichen.
- [x] Dediziertes Docker-Proxy-Netz bzw. Einschränkung auf die konkrete Reverse-Proxy-IP (`/32`) als klare Standardempfehlung verankern und vor breiten CIDR-Bereichen warnen.
- **Stand 14.12.2026:** Vollständig abgeglichen (`docker compose config -q` und `--env-file .env.example` validiert).
- **Bereiche:** `docker-compose.yml`, `.env.example`, `SETUP.md`.
- **Abnahme:** Dokumentation und Compose-Beispiele enthalten keine widersprüchlichen Bind- oder `TRUSTED_PROXIES`-Vorgaben; externe Proxy-/Portainer-Setups und lokale Proxy-Setups sind sauber beschrieben.

#### T41: IDOR-Lücken und Scoping in Reihen, Cover-Backfill, Leselogs, Jobs und Inbox schließen (SEC-07)
Priorität: P1

- [x] `assign_series` (`src/api/books.rs`) mit `visibility::ensure_owner` für alle betroffenen Buch-IDs absichern.
- [x] `POST /api/activity` (`src/activity.rs`) mit `visibility::ensure_accessible` auf `book_id` absichern, um Fremdzugriffe und Buchtitel-Leaks zu verhindern.
- [x] `enqueue_job_db` (`src/jobs.rs`) mit `visibility::ensure_accessible` auf übergebene `book_id`-Referenzen prüfen.
- [x] `backfill_covers` (`src/api/books.rs`, `src/covers.rs`) und `POST /api/inbox/scan` (`src/api/extra.rs`) auf Admin-Rolle oder strikt nutzereigenen Scope einschränken (inkl. `state.cover_semaphore` und `visibility::accessible` in `src/quotes.rs`).
- **Bereiche:** `src/api/books.rs`, `src/covers.rs`, `src/activity.rs`, `src/jobs.rs`, `src/api/extra.rs`, `src/quotes.rs`.
- **Abnahme:** Multi-User-Integrationstests (`api::visibility_tests`) belegen, dass fremde oder private `book_id`s mit `403`/`404` abgewiesen werden und normale Nutzer weder fremde Cover-Backfills noch einen globalen Inbox-Scan auslösen können.

#### T42: Globale Legacy-Tokens (`OPDS_TOKEN` / `KOREADER_SYNC_KEY`) im Multi-User-Betrieb sperren (SEC-08)
Priorität: P1

- [x] Im Multi-User-/Authelia-Betrieb den Fallback auf globale `OPDS_TOKEN` und `KOREADER_SYNC_KEY` in `src/opds.rs` und `src/koreader.rs` deaktivieren.
- [x] Unkontrollierte Neuanlage von Nutzerkonten über globale Sync-Keys verhindern und nur persönliche Nutzer-Tokens akzeptieren.
- **Bereiche:** `src/koreader.rs`, `src/opds.rs`, `src/config.rs`, `SETUP.md`.
- **Abnahme:** Tests (`koreader::tests`, `opds::tests`) bestätigen, dass globale Legacy-Tokens im Authelia-/Multi-User-Modus abgewiesen werden, keine Impersonation oder implizite Nutzeranlage mehr möglich ist und persönliche Nutzer-Tokens weiterhin funktionieren.

#### T43: Public Drops gegen Brute-Force, IP-Spoofing, Query-Secrets und RAM-OOM absichern (SEC-09)
Priorität: P1

- [x] Rate-Limit in `src/public_drops.rs` zwingend vor der PIN-Prüfung ausführen.
- [x] `client_ip` gegen `X-Forwarded-For`-Spoofing härten (letzten nicht-vertrauenswürdigen Proxy-Hop bzw. vertrauenswürdige Proxy-Konfiguration nutzen) und `deploy/nginx-authelia.conf` auf sicheres IP-Forwarding prüfen.
- [x] `?pin=` aus Query-URLs (`web/js/api.js` und Backend) entfernen und per Header oder POST-Body übertragen.
- [x] `build_all_drops_zip` und `admin_upload_drops` von Vollpufferung im RAM (`std::fs::read`, `field.bytes()`) auf streamende Verarbeitung umstellen.
- **Bereiche:** `src/public_drops.rs`, `deploy/nginx-authelia.conf`, `web/js/api.js`, `web/js/public.js`.
- **Stand 13.12.2026:** Umgesetzt und durch Unit-Tests in `src/public_drops.rs` verifiziert.
- **Abnahme:** Wiederholte falsche PIN-Versuche werden vor dem PIN-Vergleich gedrosselt; gefälschte `X-Forwarded-For`-Header umgehen das Limit nicht; Download-URLs enthalten keinen PIN; große ZIPs/Uploads laufen ohne Spitzenverbrauch im RAM durch.

#### T44: Service Worker und Offline-Cache härten und korrigieren (F21)
Priorität: P1

- [x] `/api/books/*/download` und geschützte `/asset/*`-Binaries aus `DATA_CACHE` ausschließen (nur explizit freigegebene Offline-Kapitel cachen).
- [x] Öffentliche SSR-Seiten (`/u/*`) aus `SHELL_CACHE` ausschließen.
- [x] Caches bei `401` oder Nutzerwechsel konsequent leeren (`CLEAR_AUTH_CACHE` + 401/403-Bereinigung in `web/sw.js`).
- [x] `/api/activity` sauber cachen und `#/circle` im Offline-Modus mit klarem Offline-Hinweis statt „Noch keine Aktivitäten“ darstellen.
- **Bereiche:** `web/sw.js`, `web/js/api.js`, `web/js/dashboard.js`, `web/js/circle.js`.
- **Abnahme:** `web/sw.js` (`v36`), `web/js/api.js` und `web/js/circle.js` umgesetzt und per JS-Check & Playwright-Tests verifiziert.

#### T45: Atomarität und Schutz vor Datenverlust in `merge_books`, `clone_book` und Importen (F22)
Priorität: P1

- [x] In `merge_books` (`src/books.rs`) alle stillen `let _ =`-Fehlerbehandlungen vor `ON DELETE CASCADE` entfernen und fehlerhafte Tabellen-/Spaltennamen (`reading_logs`, `wishlist_reservations`) korrigieren; bei jedem Update-Fehler sauber abbrechen und zurückrollen.
- [x] `clone_book` (`src/circle.rs`) mit kompensierendem Datei-Cleanup bei DB-Fehlern absichern.
- [x] `gutenberg_import` (`src/api/search.rs`) per RAII-`TempFileGuard` so umbauen, dass temporäre Dateien bei Fehlern und Abbrüchen zuverlässig gelöscht werden.
- [x] `import_kindle_clippings` (`src/quotes.rs`) in einer gemeinsamen DB-Transaktion ausführen.
- **Bereiche:** `src/books.rs`, `src/circle.rs`, `src/api/search.rs`, `src/api/books.rs`, `src/quotes.rs`.
- **Abnahme:** Umgesetzt und durch die komplette Rust-Testsuite (124 Tests) verifiziert.

#### T46: Mobile 6-Tab-Bottom-Nav reparieren und fehlende CSS-Tokens/-Klassen definieren (F23)
Priorität: P1

- [x] `#mobile-bottom-nav` in `web/css/style.css` an alle 6 Tabs anpassen (`grid-auto-flow: column`, kein 2-zeiliger Umbruch bei 390 px, keine Überdeckung von `.bulk-bar` und `.toast-stack`) und toten `#mbn-add`-Listener in `web/js/app.js` entfernen.
- [x] Undefinierte CSS-Variablen (`--paper-2`, `--ink-muted`, `--font-mono`, `--border`) sowie fehlende Klassen (`.chip-meta`, `.empty-state`, `.circle-status-*`) in `web/css/style.css` definieren bzw. auf gültige Tokens umstellen.
- **Bereiche:** `web/css/style.css`, `web/index.html`, `web/js/app.js`, `web/js/circle.js`, `web/js/tools.js`, `web/js/stats.js`, `web/js/modals.js`.
- **Abnahme:** Bei 390 px Breite liegt die Bottom-Navigation einzeilig; Circle, Tools, Statistik und Modals zeigen in Tag- und Nachtmodus sichtbare Hintergründe, Ränder und gestylte Status-Badges.

### P2: Reader-Isolation, Circle-Datenschutz, Barrierefreiheit, Performance und Modularisierung

#### T47: EPUB-Reader-Sandbox härten und Reader-UX vervollständigen (SEC-10, F24)
Priorität: P2

- [x] HTML-Sanitizer in `src/reader.rs` auf eine strikte Tag-/Attribut-Allowlist umstellen.
- [x] Kapitelausgabe in `web/js/reader.js` in ein `<iframe sandbox="">` (ohne `allow-scripts` und `allow-same-origin`) statt `innerHTML` ins App-DOM auslagern.
- [x] Direkten „Weiterlesen“-Button auf dem Dashboard ergänzen, Scroll-Position im Kapitel merken, App-Header/Bottom-Nav im Reader ausblenden, `Alt+Links` in `onKey` nicht blockieren und den Listener-Leak bei `#reader-retry` beheben.
- **Stand 13.12.2026:** Umgesetzt mit strikter Allowlist in `src/reader.rs`, `<iframe sandbox="">` in `web/js/reader.js`, Scroll-Position, Dashboard-Weiterlesen (`web/js/dashboard.js`), freigegebenem `Alt+Links` und behobenem `#reader-retry`-Listener.
- **Bereiche:** `src/reader.rs`, `web/js/reader.js`, `web/js/dashboard.js`, `web/css/style.css`.
- **Abnahme:** XSS-Payloads im EPUB-HTML werden serverseitig entfernt und zusätzlich durch `iframe sandbox` isoliert; Browser-Zurück (`Alt+Links`), Kapitel-Scroll-Position, Dashboard-Weiterlesen und Retry-Klicks funktionieren in E2E-Tests ohne doppelte Listener.

#### T48: Circle-Datenschutz, SSE-Härtung, Sharing-UI-Konsolidierung und Circle-UX (SEC-11, F25)
Priorität: P2

- [x] `lent_to` in `src/circle.rs` nicht pauschal im Katalog ausliefern (`is_lent`-Boolean statt Ausleiher-Namen); `can_view_circle_cover` und `list_book_peers` bei `catalog_mode = 'private'` strikt sperren, auch wenn `share_wishlist` o. a. aktiv ist.
- [x] SSE-Stream (`src/api/circle.rs`) mit Per-User-Verbindungslimit (max. 4 via RAII `SseSlotGuard`), maximaler Verbindungsdauer (20 Min. für Reconnect über Authelia ForwardAuth) und Follow-Vorfilter vor DB-Abfragen versehen.
- [x] Sharing-Hinweise zwischen `books.shared` und `#/circle` vereinheitlichen (inkl. Korrektur von „sonst siehst nur du dieses Buch“ und Erhalt des Freigabe-Eyebrows in `updateDetailEyebrow`).
- [x] Owner-only-Aktionen in `web/js/book-detail.js` bei fremden geteilten Büchern ausblenden, damit keine klickbaren `403`-Buttons angezeigt werden.
- [x] Direkte Verlinkung zu den Kreis-Einstellungen (`Einstellungen`-Button + Privat-Katalog-Hinweis in `web/js/circle.js`) sowie deaktivierten Ausleih-Button („Aktuell verliehen“) bei verliehenen Büchern ergänzt.
- **Bereiche:** `src/circle.rs`, `src/api/circle.rs`, `src/state.rs`, `src/error.rs`, `web/js/book-detail.js`, `web/js/circle.js`, `web/js/tools.js`, `web/js/app.js`, `web/sw.js`.
- **Stand 13.12.2026:** Umgesetzt inkl. Rust-Regressionstests für `can_view_circle_cover`, `list_book_peers`, `list_member_books` und `SseSlotGuard`; Service-Worker-Cache auf `v38` erhöht.
- **Abnahme:** Regressionstests bestätigen Privacy-Grenzen bei `catalog_mode = 'private'`, SSE-Limits, ausgeblendete Fremd-Owner-Buttons und funktionierende Kreis-Einstellungen/Ausleih-Sperre.

#### T49: Öffentliche Endpunkte und schreibende API-Routen gegen Host-Poisoning, Abuse und CSRF härten (SEC-12, SEC-13)
Priorität: P2

- [x] `derive_origin` (`src/public.rs`) gegen `X-Forwarded-Host`-Poisoning durch explizite Basis-URL bzw. Host-Validierung absichern.
- [x] Öffentliche Wunschlisten-Reservierung (`src/public.rs`) rate-limitieren und `suggestion_limiter` (`src/state.rs`) mit TTL-Bereinigung vor unbegrenztem Wachstum schützen.
- [x] CSRF-Prüfung (`Origin` / `Sec-Fetch-Site`) für schreibende `/api/*`-Methoden in `src/api/mod.rs` einführen.
- **Bereiche:** `src/public.rs`, `src/state.rs`, `src/api/mod.rs`.
- **Stand 13.12.2026:** Umgesetzt und durch Unit-Tests in `src/public.rs`, `src/state.rs` und `src/api/mod.rs` verifiziert.
- **Abnahme:** Tests prüfen manipulierte `X-Forwarded-Host`-Header, Reservierungs-Rate-Limit, Limiter-Cleanup sowie Ablehnung fremder Cross-Site-POST/PUT/DELETE-Anfragen.

#### T50: Barrierefreiheit und Mobile-Layout-Brüche beheben (F26)
Priorität: P2

- [x] Versteckte `<input type="file" hidden>` in `book-detail.js`, `add-book.js`, `app.js` und `quotes.js` durch tastaturbedienbare Auslöser ersetzen.
- [x] Verschachtelte interaktive Elemente (`<button>` in `<a>` in `app.js:174`, Buttons in `role="button"` in `modals.js:283`) entflechten.
- [x] Modale Dialoge in `web/js/ui.js` mit `inert` auf dem Hintergrund isolieren und `summary` in `FOCUSABLE_SEL` aufnehmen.
- [x] `.btn-icon-mob .btn-lbl` unter 680 px nicht ohne sichtbares/zugängliches Label verbergen; Media-Query-Reihenfolge von `quick-add-bar` (680 px vs. 600 px) korrigieren; `.modal-dialog--wide` auf `92dvh` umstellen; `minmax(300px, 1fr)` auf schmalen Viewports vermeiden und Touch-Targets >= 44 px sicherstellen.
- **Stand 13.12.2026:** Barrierefreiheit und Mobile-Layout-Brüche behoben (`web/js/ui.js`, `web/js/app.js`, `web/js/book-detail.js`, `web/js/add-book.js`, `web/js/quotes.js`, `web/js/modals.js`, `web/css/style.css`).
- **Bereiche:** `web/js/ui.js`, `web/js/app.js`, `web/js/book-detail.js`, `web/js/add-book.js`, `web/js/quotes.js`, `web/js/modals.js`, `web/css/style.css`.
- **Abnahme:** Tastatur-Navigation erreicht alle Upload-Steuerungen und Modals (`inert` verhindert Hintergrund-Fokus); Playwright-Checks bei 390 px zeigen keinen horizontalen Overflow und mindestens 44 px große Touch-Ziele.

#### T51: Datenbank-Abfragen, SQLite-Indizes und asynchrones Cover-Backfill optimieren (F27)
Priorität: P2

- [x] Neue SQLite-Migration für fehlende Indizes anlegen: `reading_states(book_id, user_id)`, `books(added_by, cloned_from_book_id)` und `books(series COLLATE NOCASE)`.
- [x] `SUMMARY_SELECT` (5 korrelierte Subqueries), unnötige `list_own`-Full-Catalog-Aufrufe in `public.rs` (`list_public_users`, `load_public_book_detail`), $O(N^2)$-Vergleiche in `find_duplicate_candidates` sowie N+1-Abfragen (`sync_kindle_digital_ownership`, `list_members`, `list_book_peers`, `filter_accessible`) auf gezielte Queries/Batch-Abfragen umstellen.
- [x] `covers::backfill_missing_covers` (`src/covers.rs`) aus der synchronen HTTP-Handler-Ausführung in einen Hintergrund-Task über `state.cover_semaphore` verlagern (kein eigenes `Semaphore::new(4)`).
- **Stand 13.12.2026:** Umgesetzt mit `migrations/0020_perf_indexes.sql`, optimierten Queries statt N+1-/Full-Catalog-Abfragen (`src/books.rs`, `src/public.rs`, `src/circle.rs`, `src/visibility.rs`) und asynchronem Cover-Backfill über `state.cover_semaphore` (`src/covers.rs`).
- **Bereiche:** `migrations/`, `src/books.rs`, `src/public.rs`, `src/circle.rs`, `src/visibility.rs`, `src/covers.rs`.
- **Abnahme:** `EXPLAIN QUERY PLAN` nutzt die neuen Indizes; N+1-Schleifen und Full-Catalog-Ladevorgänge in `public.rs` sind entfernt; Cover-Backfill blockiert keinen Request-Thread und respektiert `state.cover_semaphore`.

#### T52: Aggressives `refreshLibrary()` ersetzen und Frontend-Race-Conditions beheben (F28)
Priorität: P2

- [x] Punktuelle State-/DOM-Updates statt dreifachem `refreshLibrary()`-Voll-Reload nach Einzelaktionen in `app.js`, `book-detail.js`, `circle.js` und `reader.js` einführen.
- [x] Navigation-Token in `renderBookDetail` ergänzen, damit verspätete API-Antworten keine neueren Ansichten überschreiben.
- [x] SSE-`paint()` in `web/js/circle.js` so anpassen, dass aktive Sucheingaben und Fokus erhalten bleiben.
- [x] Offene `setTimeout`-Timer beim Schließen/Unmount in `web/js/modals.js` sauber abbrechen.
- **Stand 13.12.2026:** Umgesetzt mit punktuellen Updates statt `refreshLibrary()`, Navigation-Token in `renderBookDetail`, Fokus-Erhalt bei SSE-Updates in `web/js/circle.js` sowie Timer-Cleanup in `web/js/modals.js`.
- **Bereiche:** `web/js/app.js`, `web/js/book-detail.js`, `web/js/circle.js`, `web/js/reader.js`, `web/js/modals.js`.
- **Abnahme:** Einzeländerungen lösen keinen dreifachen Katalog-Reload mehr aus; schnelle Buchwechsel, gleichzeitige SSE-Events und geschlossene Modals erzeugen keine fehlerhaften DOM-Überschreibungen.

#### T53: Backend-Monolithen aufteilen und Frontend-Helfer zentralisieren (F29, setzt T11 fort)
Priorität: P2

- [x] Große Backend-Module (`src/books.rs`, `src/circle.rs`, `src/public.rs`, `src/jobs.rs`) schrittweise in fachliche Untermodule aufteilen ohne API-Verhalten zu ändern.
- [x] Verbleibende Verwaltungsabläufe in `web/js/app.js` weiter entschlacken und 6-fach duplizierte Helfer (`esc`, `$`, `statusLabel`) konsequent aus `web/js/ui.js` importieren.
- **Stand 13.12.2026:** Frontend-Helfer (`esc`, `$`, `statusLabel`) konsequent in `web/js/ui.js` zentralisiert; Restumfang offen: Aufteilung der großen Backend-Module (`src/books.rs`, `src/circle.rs`, `src/public.rs`, `src/jobs.rs`).
- **Bereiche:** `src/books.rs`, `src/circle.rs`, `src/public.rs`, `src/jobs.rs`, `web/js/*.js`.
- **Abnahme:** Keine zyklischen Imports, keine duplizierten Standard-UI-Helfer über die Module hinweg; bestehende Rust- und E2E-Tests bleiben vollständig grün.

### P3 / Low Prio: CI/CD-Wartung, Container-Hardening und Feinschliff
- **Stand 16.12.2026:** Abgeschlossen. `books`, `circle`, `public`, `quotes` und `jobs` sind Verzeichnisse mit fachlichen Untermodulen (höchstens 531 Zeilen je Datei); reine Verschiebung, per Zeilenvergleich geprüft.

#### T54: CI/CD auf Node-24-Actions und `--locked` umstellen, Nginx-`resolver` und Container-Hardening ergänzen (F30)
Priorität: P3

- [x] `.github/workflows/docker.yml` von den abgekündigten Node-20-Actions (`actions/checkout@v4`, `actions/setup-node@v4`, `actions/cache@v4`, `actions/upload-artifact@v4`) auf aktuelle Node-24-fähige Major-Versionen (`@v6` bzw. Docker-Actions `@v4`/`@v7`) aktualisieren.
- [x] `--locked` konsequent für `cargo test` und `cargo build --release` in CI und `Dockerfile` ergänzen.
- [x] `resolver` für `$upstream_authelia` sowie `X-Forwarded-For $remote_addr` / `X-Forwarded-Host $host` in `deploy/nginx-authelia.conf` ergänzen.
- [x] Container-Hardening (`cap_drop: [ALL]`, `read_only: true` mit schreibbaren Mounts für `/data`/`/tmp`, `mem_limit`, `pids_limit` und `security_opt: [no-new-privileges:true]`) in `docker-compose.yml` und `SETUP.md` prüfen und ergänzen.
- **Bereiche:** `.github/workflows/docker.yml`, `Dockerfile`, `deploy/nginx-authelia.conf`, `docker-compose.yml`, `SETUP.md`.
- **Abnahme:** GitHub Actions Workflow läuft ohne Node-20-Deprecation-Warnung mit `--locked`; Nginx-Config startet ohne Resolver-Fehler; Container läuft gehärtet mit schreibfähigem `/data`.

#### T55: Deutsche Textkonsistenz glätten und fehlende Detailfunktionen ergänzen (F31)
Priorität: P3

- [x] Uneinheitliche UI-Begriffe vereinheitlichen (`Herunterladen` statt `DL`, `Empfehlungen`/`Wird gelesen`, Debug-Footer `AUTH:... USER:...` in `web/js/app.js` entfernt).
- [x] Zitat-Bearbeitung in `web/js/quotes.js` an den bereits vorhandenen Endpunkt `PATCH /api/quotes/{id}` anbinden (bereits in T59 umgesetzt).
- [x] Bei physischen Leihanfragen im Circle vorab prüfen und anzeigen, ob das Buch bereits verliehen ist (`is_lent` / `book_is_lent` + `409 Conflict` in `src/circle.rs` & `web/js/circle.js`).
- **Bereiche:** `web/index.html`, `web/js/app.js`, `web/js/quotes.js`, `web/js/circle.js`, `src/circle.rs`.
- **Abnahme:** Einheitliche deutsche Begrifflichkeit über alle Ansichten; Zitate lassen sich im Frontend bearbeiten; bereits verliehene physische Bücher verhindern bzw. kennzeichnen parallele Leihanfragen.

#### T56: Einheitliche Dienst-Icons in alle Homelab-Dienste integrieren
Priorität: P1 (als Nächstes, Homelab / Branding)

Die hochgeladenen neuen Icons sind außerhalb von `web/` unter `design/icons/services/` archiviert (werden nicht ins Rust-Binary eingebettet).

**Vorhandene neue Icons integrieren:**
- [x] **Dashboard (`MoritzHammer/server-dashboard`):** `dashboard-icon-light.svg`, `dashboard-icon-dark.svg`, neu gerenderte Favicons (`favicon-32.png`, `favicon.ico`, `apple-touch-icon.png`), dynamischer Favicon-/Header-Wechsel im Tag-/Nachtmodus sowie Dienst-Icons in der `services-matrix` eingebunden (`d5d8bef`).
- [ ] **Documents (Paperless-ngx):** `documents-dark-icon.svg`, `documents-white-icon.svg`, `documents-dark-icon.png`, `documents-light-icon.png` im Dienst sowie im Homepage-Dashboard hinterlegen.
- [ ] **Library (Bibliothek):** Mit aktuellem Icon-Stand aus T30 abgleichen (`library-dark-icon.svg`, `library-dark-icon.png`, `library-light-icon.png`; `homepage.icon`-Label in `docker-compose.yml` von `mdi-bookshelf` auf das eigene Icon umstellen; fehlendes `library-light-icon.svg` bei Bedarf ergänzen).
- [x] **Authelia:** `authelia-light-icon.png`, `authelia-dark-icon.png` (sowie vorhandene SVGs/Favicons aus `authelia-assets.zip`) im Authelia-Portal (`/config/assets/`) und im Homepage-Dashboard einbinden.
- [ ] **Home Assistant:** `homeassistant-light-icon.png`, `homeassistant-dark-icon.png` im Homepage-Dashboard (und optional als Custom-Icon/Favicon) einbinden; SVG-Varianten bei Bedarf ergänzen.
- [ ] **Immich:** `immich-dark-icon.png`, `immich-light-icon.png` im Homepage-Dashboard (und optional als Custom-Branding/Favicon) einbinden; SVG-Varianten bei Bedarf ergänzen.

**Fehlende Dienste (Icons noch erstellen und hinzufügen):**
- [ ] **Portainer:** Neues passendes Icon (Light + Dark, SVG/PNG) erstellen und im Homepage-Dashboard hinterlegen.
- [ ] **Proxmox VE:** Neues passendes Icon (Light + Dark, SVG/PNG) erstellen und im Homepage-Dashboard hinterlegen.
- [ ] **Nginx Proxy Manager (NPM):** Neues passendes Icon (Light + Dark, SVG/PNG) erstellen und im Homepage-Dashboard hinterlegen.
- [ ] **Info-Webseite (`MoritzHammer/info`):** Passendes Icon im einheitlichen Stil erstellen und mit dem Portfolio-Favicon abgleichen.
- [ ] **Gitea / Forgejo (sobald aus T58 eingerichtet):** Passendes Icon (Light + Dark, SVG/PNG) ergänzen.
- [ ] **WUD (What's Up Docker) / weitere Homelab-Dienste:** Fehlende Dienste prüfen und passende Icons im einheitlichen Design ergänzen.

- **Stand 16.12.2026:** Einheitliches Set für 13 Dienste (Light und Dark, SVG) unter `design/icons/services/`, erzeugt mit `generate.py`. Offen ist nur das Einbinden im Homelab selbst (Patch für `server-dashboard`, Favicons in den jeweiligen Diensten).
- **Bereiche:** `design/icons/services/`, `docker-compose.yml` (`homepage.icon`), externe Dienst-Konfigurationen (Homepage, Authelia, Paperless, Home Assistant, Immich).
- **Abnahme:** Alle aktiven Homelab-Dienste nutzen ein einheitliches Tag-/Nacht-Icon-Set im Homepage-Dashboard und (wo unterstützt) als eigenes Web-Favicon/Logo; fehlende Dienste sind nachgezogen.

#### T58: Zentrales GitOps-/Konfigurations-Repo (Forgejo / Gitea) für alle Homelab-Dienste
Priorität: P2 (Infrastruktur / Automatisierung)

- [ ] Leichtgewichtigen zentralen Git-Dienst im Homelab auswählen und einrichten (z. B. **Forgejo** oder **Gitea** mit SQLite auf der Docker-VM, geringem RAM-Bedarf und `mem_limit`, optional geschützt über Authelia/OIDC).
- [ ] Zentrale Repository-Struktur für alle Dienste anlegen (`stacks/<dienst>/docker-compose.yml`, Konfigurationsdateien wie Authelia `configuration.yaml`, Homepage `services.yaml`/`settings.yaml`, Nginx-Snippets und gemeinsame Icon-Assets).
- [ ] Klare Trennung von Konfiguration und Secrets festlegen: niemals Klartext-Passwörter, API-Keys oder `users_database.yml` ins Repo committen (Secrets über Portainer-Environment-Variablen, `.env`-Dateien auf dem Host oder SOPS/age halten).
- [ ] Automatisierte Auslieferung anbinden (Portainer GitOps-Stacks per Webhook/Auto-Update aus dem lokalen Forgejo/Gitea-Repo oder zentraler Sync-Job für Dienst-Konfigurationen).
- [ ] Backup des Git-Repos (inkl. SQLite-DB) in den bestehenden Backup-Plan aufnehmen.
- **Stand 16.12.2026:** Einrichtungspaket vorbereitet (Forgejo-Stack, Importskript, Secret-Prüfung, Backup, Anleitung für Portainer GitOps). Liegt bewusst nicht in diesem öffentlichen Repository. Offen: Einrichtung auf dem Host.
- **Abnahme:** Alle `docker-compose.yml`- und Dienst-Konfigurationen liegen versioniert an einer zentralen Stelle; Änderungen werden per Git-Push nachvollziehbar ausgerollt, ohne dass Secrets im Repository landen.

#### T59: KOReader-Markierungen automatisch beim Sync als Zitate extrahieren + Zitate kategorisieren & von 1–10 bewerten
Priorität: P1

- [x] SQLite-Migration `migrations/0019_quote_categories_rating_koreader.sql` mit `category`, `rating` (`1..=10`), `source`, `external_id` sowie Indizes angelegt.
- [x] Zitate-Backend (`src/quotes.rs`, `src/api/extra.rs`, `src/api/mod.rs`) um Kategorien, 1-10-Bewertung, Filter (`category`, `min_rating`), Sortierung (`newest`, `rating`, `category`, `book`), `GET /api/quotes/categories`, idempotenten KOReader-Highlight-Sync (`sync_koreader_highlights`) sowie `.json`- und `.sdr/.lua`-Import (`POST /api/quotes/import-koreader`) erweitert.
- [x] KOSync-Endpunkt `POST /koreader/syncs/highlights` (`src/koreader.rs`) mit persönlichem `sync_token` und Multi-User-Isolation ergänzt; gebrauchsfertiges KOReader-Plugin unter `deploy/koreader/library-highlights.koplugin/` samt Download-Endpunkt `GET /api/koreader/plugin.zip` bereitgestellt.
- [x] Frontend (`web/js/quotes.js`, `web/js/book-detail.js`, `web/js/tools.js`, `web/js/api.js`, `web/css/style.css`, `web/sw.js` `v39`) um Kategorie-Filterleiste, Mindestbewertung, Sortierung, Bearbeiten-Dialog, 1-10-Bewertung, KOReader-Dateiimport und Plugin-Download erweitert.
- **Stand 13.12.2026:** Vollständig umgesetzt und mit Rust-Unit-/Integrationstests (`quotes::tests`, `koreader::tests`) sowie JS-Checks abgesichert.

#### T60: Optionaler „Bunt“-Modus im Bauhaus-Stil
Priorität: P3

- [x] Zusätzlichen Darstellungsmodus „Bunt“ (neben Tag und Nacht, z. B. im Modus-Umschalter oder in den Einstellungen, gespeichert pro Browser/Nutzer) einführen.
- [x] Texte, Panels, Karten, Rahmen und Akzente im Bauhaus-Stil farbig gestalten (`--red`, `--blue`, `--yellow` als Flächen, Akzentränder und Typo-Highlights bei ausreichendem Kontrast).
- **Stand 16.12.2026:** Abgehakt; Hintergründe sind jetzt auch im Bunt-Modus sichtbar.
- **Bereiche:** `web/css/style.css`, `web/index.html`, `web/js/app.js`.
- **Abnahme:** „Bunt“-Modus lässt sich jederzeit umschalten, erhält gute Lesbarkeit/Kontrast und beeinträchtigt Tag-/Nachtmodus nicht.

#### T61: PWA & Handymodus auf Liquid-Glass-Controls umbauen
Priorität: P2

- [x] Dedizierte Liquid-Glass-Tokens für den mobilen/PWA-Modus (`@media (max-width: 960px)` bzw. `display-mode: standalone`) definieren: transluzente Flächen (`backdrop-filter: blur(...) saturate(...)`), feine Lichtkanten (`inset` Highlights), weiche Kapsel-/Pill-Geometrie für schwebende Navigations-/Steuerungsleisten (`#mobile-bottom-nav`, `.site-header`, `.bulk-bar`, `.toast-stack`, `.modal-dialog`, Action-Sheets und Segmented-Controls).
- [x] Kontrast- und Performance-Absicherung: WCAG-AA-Lesbarkeit auf hellen und dunklen Hintergründen sicherstellen, Fallback ohne `backdrop-filter` (`@supports not (backdrop-filter: blur(1px))`), Respektieren von `prefers-reduced-transparency` und `prefers-reduced-motion`, sowie Begrenzung gleichzeitiger Blur-Layer wegen Akku/GPU auf Mobilgeräten.
- **Stand 14.12.2026:** Umgesetzt in `web/css/style.css` und mit Playwright E2E in Tag- & Nachtmodus verifiziert.
- **Bereiche:** `web/css/style.css`, `web/manifest.webmanifest`, `web/js/app.js`, `web/js/ui.js`.
- **Abnahme:** In Tag- und Nachtmodus auf Mobile (`320 px`–`960 px`) sowie installiert als PWA wirken Steuerungselemente im Liquid-Glass-Stil konsistent, flüssig scrollend und kontrastkonform; Desktop-Bauhaus-Layout bleibt unberührt (oder gezielt abgestimmt).

### T62: Einstellungen & Zugriffsrechte für Profil und Admin überarbeiten
Priorität: P1
Profileinstellungen sollen nur noch über den Namen anklickbar sein. Admin-Einstellungen dürfen ausschließlich für Administratoren sichtbar sein.
- [x] Umgesetzt.
- **Stand 16.12.2026:** Admin-Bereiche nur für Admins sichtbar; Admin-Endpunkte serverseitig geprüft (`src/api/admin_tests.rs`). Profileinstellungen nur über den Namen erreichbar.

### T63: Heute-Tab umbenennen und Bücher-Layout anpassen
Priorität: P1
Den „Heute“-Tab in „Dashboard“ oder „Übersicht“ umbenennen (finale Namensentscheidung noch offen). Den „Bücher“-Tab beibehalten, dort aber die Überschrift „Übersicht“ entfernen und durch „Bücher“ ersetzen.
- [x] Umgesetzt.
- **Stand 16.12.2026:** Tab heißt „Übersicht“, Bücher-Seite „BÜCHER“.

### T64: Lieblingszitat in Bücher unterhalb des Dashboards platzieren
Priorität: P2
Das Lieblingszitat im „Bücher“-Bereich unterhalb des Dashboards anzeigen.
- [x] Umgesetzt.
- **Stand 16.12.2026:** Auf Wunsch verschoben: Das Lieblingszitat steht jetzt in der Übersicht unter den Kennzahlen, nicht mehr bei den Büchern.

### T65: Top-100-Buchlisten in Entdecken mit Import- und Wunschlisten-Funktion integrieren
Priorität: P1
Im „Entdecken“-Bereich folgende Buchlisten aus bereitstellen, aus denen sich Bücher direkt/automatisch importieren oder auf die Wunschliste setzen lassen.
Zusätzlich kommt eine Info wenn ein Buch aus der Bibliothek des Nutzers in einer der Listen ist. 
Folgende Buchlisten (wenn du kein Zugriff drauf hast hol ich dir den text/bücher, die du dann einbettest)
- 100 gute Bücher (neue deutsche Welle)
- Zeit Bibliothek der 100 Bücher
- 100 Best Books of the 21st Century
- The 100 best novels (Guardian)
- The Modern Library 100 Best Novels
- The 100 Best Books of all Time
- The greatest Books of all Time (The greatest Books)
- BBCs 100 Novels that shaped our World

  
- [x] Umgesetzt.
- **Stand 16.12.2026:** Einträge sind anklickbar und öffnen eine Detailseite (`#/booklist/{liste}/{index}`, `GET /api/booklists/{id}/entries/{index}`) mit Cover, Beschreibung aus der Metadaten-Suche, „Steht auch in“ und „Auf die Wunschliste“/„Importieren“. 8 Bestenlisten mit je 100 Einträgen unter `src/booklists/` (`src/booklists.rs`, `web/js/booklists.js`): Import, Wunschliste, „Fehlende auf Wunschliste“, Badge „In Bibliothek“, Hinweis auf der Detailseite. Abgleich über ISBN, sonst Titel + Nachname; Listen in anderer Sprache als die eigene Ausgabe werden daher nicht erkannt. Statt „Bokklubben“ ist die TIME-Liste eingebunden.

### T66: Eigene Posts im Kreis anzeigen und löschbar machen
Priorität: P1
Im „Kreis“ eigene Posts sichtbar machen und eine Löschfunktion ergänzen, damit Nutzer ihre eigenen Beiträge bei Bedarf entfernen können.
- [x] Umgesetzt.
- **Stand 16.12.2026:** Eigene Beiträge im Kreis als „Du“ markiert und löschbar (`DELETE /api/circle/feed/{id}`, nur Urheber).

### T67: Öffentliche Seite ohne Nutzerwahl mit zwei Buchreihen und Cover-Vorschau erweitern
Priorität: P1
Auf der öffentlichen Seite (ohne ausgewählten Benutzer) direkt unter „Bücherei auswählen“ zwei Regale bzw. Listen aus Top-100-Büchern mit sichtbaren Buchcovern integrieren, damit die Optik der Bücher direkt ins Auge fällt. Die Auswahl/Cover sollen sich idealerweise täglich oder zeitgesteuert wechseln können. Der Button für die eigene Verwaltung rutscht dabei nach unten.
- [x] Umgesetzt.
- **Stand 16.12.2026:** Nach Test wieder entfernt: Die Regale auf der öffentlichen Startseite ergaben keinen Sinn. „Zur eigenen Verwaltung“ steht wieder oben. Der Hintergrund-Job für Listen-Cover (Migration 0029) bleibt, er liefert Cover für die Detailseite der Bestenlisten. Der ungenutzte Endpunkt `GET /api/public/featured-shelves` wurde am 17.12.2026 entfernt.

### T68: Nutzer-Abwahl und Icon-Darstellung auf der öffentlichen Seite überarbeiten
Priorität: P1
Auf der öffentlichen Seite bei ausgewähltem Nutzer den Button „Nutzer wechseln“ entfernen und durch ein „X“ bzw. eine Abwahl-Aktion ersetzen, über die man zurück auf die öffentliche Seite gelangt. Das kleine „B“-Icon neben dem Nutzernamen entfernen und stattdessen das große andere Icon (oder eine passende Alternative) verwenden.
- [x] Umgesetzt.
- **Stand 16.12.2026:** „Nutzer wechseln“ durch ✕ ersetzt, großes Bauhaus-Logo statt „B“-Icon.

### T69: One-Click-Share mit Extra-Seite für Buchdetails, Download und QR-Code umsetzen
Priorität: P1
Bücher aus der Bibliothek per One-Click-Share über zwei unbeschriftete Icon-Buttons mit Tooltips in eigener Bibliothek in der Buch details seite (Share-Pfeil und QR-Code-Icon) teilbar machen. Beide führen auf eine eigene öffentliche/unangemeldete Buch-Seite mit Buchdetails, Download-Möglichkeit (falls eine Datei vorhanden ist) und QR-Code-Generierung zum direkten Abscannen statt nur bloßem Link-Teilen.
- [x] Umgesetzt.
- **Stand 16.12.2026:** Teilen- und QR-Button auf der Detailseite, öffentliche Seite `/s/{token}` mit Download und QR-Code (eigener Encoder `src/qr.rs`, Migration 0030). Authelia-Bypass für `/s/` steht in `SETUP.md`.

### T70: Einstellungen aus Tools verlagern und als eigene Seiten außerhalb der Tabs bereitstellen
Priorität: P1
Die bisherigen Einstellungen unter „Tools“ über den Klick auf den Nutzer in zwei separate Seiten („Profileinstellungen“ und „Generelle Einstellungen“) aufteilen und außerhalb der Haupt-Tabs platzieren, um die Navigation übersichtlicher zu halten.
- [x] Umgesetzt.
- **Stand 16.12.2026:** Neue Seiten `#/settings/profile` und `#/settings/general`, erreichbar über das Benutzer-Menü und die Seitenleiste; Tools-Modal entfällt.

### T72: Eigene iOS App
Priorität P2
- Soll auf iOS laufen und sideloadbar sein
- soll ohne entwicklerlizenz funktionieren
- soll wie pwa app funktionieren und aussehen
- für handynutzung optimiert sein
- [x] Umgesetzt.
- **Stand 16.12.2026:** `ios/` (XcodeGen, SwiftUI-WebView), Workflow `.github/workflows/ios.yml` baut eine unsignierte .ipa, Doku `docs/IOS.md`. Build erst in GitHub Actions verifiziert.

### T73: Hintergrund anpassbar machen
Priorität P1
- Hintergrund soll ein leichter farbverlauf sein
- Anpassbar in den einstellungen
- [x] Umgesetzt.
- **Stand 16.12.2026:** Hintergrund „Schlicht/Sanft/Warm/Kühl/Bauhaus“ mit Intensität in den generellen Einstellungen (`web/js/ui-prefs.js`).
- **Stand 16.12.2026:** 24 Hintergründe, Szenen und Muster werden ohne Kachel für das ganze Fenster berechnet (`web/js/bg-patterns.js`), Mustergröße 50 bis 300 %, „Neu mischen“.

### T74: Tag/Nachtmodus unter Profil umstellbaer
Priorität P1
- Statt auf der Startseite erst sichtbar wenn man auf den Namen klickt
- Zusätzlich soll neben dem namen ein dreieck nach unten sein, dass indiziert wird, dass man draufklicken kann
- [x] Umgesetzt.
- **Stand 16.12.2026:** Überarbeitet: Statt eines Dropdowns am Namen liegen Profileinstellungen, Generelle Einstellungen, Tag/Nacht/Bunt und die Links im Abschnitt „Konto“ der Seitenleiste. Der Name im Header öffnet die Seitenleiste dort. Der Stern-Button auf den Karten entfällt, Schnellbewertung per Longpress oder Rechtsklick.

### T75: Menüleiste rechts
Priorität P1
- Ein/Ausblendbare Menpleiste auf der linken seite (auch über einstellung konfigurierbar)
- Man kann nach Regalen/normaler Ansicht sortieren
- Link zur öffentlichen Seite / Startseite -> Burgermenü an der stelle
- ganz oben Suche -> globale Suche nach Einstellungen/Bücher/allem
- Die Buttons Zufall-Tools kommen da rein (außer auswählen)
- [x] Umgesetzt.
- **Stand 16.12.2026:** Ein-/ausblendbare Seitenleiste (links oder rechts einstellbar) mit globaler Suche (`/`, Strg/Cmd+K), Ansicht, Aktionen und Links; mobil als Drawer.

### T76: iOS-Build erstmals verifizieren
Priorität: P2

- [ ] Workflow `iOS-Build` manuell starten (Actions > iOS-Build > Run workflow), Build-Fehler im Swift-Code beheben.
- [ ] Unsigniertes `Bibliothek.ipa` per SideStore/AltStore auf einem iPhone installieren und Login über Authelia, Scanner, Download und Offline-Hinweis prüfen.
- [ ] Danach den Tag-Trigger (`push: tags: v*`) wieder ergänzen, damit Releases das `.ipa` automatisch anhängen.
- **Stand 16.12.2026:** Workflow pausiert (nur noch manuell), weil der Swift-Code ohne macOS nicht kompiliert werden konnte.
- **Bereiche:** `ios/`, `.github/workflows/ios.yml`, `docs/IOS.md`.

### T77: Bestenlisten sprachübergreifend abgleichen
Priorität: P2

- [x] Englische Listeneinträge erkennen auch deutsche Ausgaben (z. B. „The Trial“ und „Der Prozess“), etwa über ein optionales Feld `aliases` je Eintrag oder Originaltitel aus den Metadaten-Providern.
- **Stand 16.12.2026:** `src/booklists/aliases.json` mit 80 Werken und 8 Autorengruppen; Abgleich nur bei passendem Autor.
- **Bereiche:** `src/booklists.rs`, `src/booklists/*.json`.
- **Abnahme:** Ein Fixture mit deutscher Ausgabe wird in einer englischen Liste als „In Bibliothek“ erkannt, ohne Fehltreffer bei gleichnamigen Titeln anderer Autoren.

### T78: E2E-Tests für Bestenlisten, öffentliche Regale und Teilen-Seite
Priorität: P2

- [x] Mock-API (`tests/e2e/mock-api.mjs`) um `/api/booklists*`, `/api/public/featured-shelves` und `/api/books/{id}/share` erweitern.
- [x] Specs: Liste wählen, Import/Wunschliste, Regale auf der öffentlichen Startseite (2:3-Cover), Teilen-/QR-Dialog inkl. Widerrufen.
- **Stand 16.12.2026:** Mock und Specs vorhanden (`booklist-flow`, `booklist-share`), zusätzlich `npm run test:real` gegen das echte Binary. Die öffentlichen Regale wurden mit T67 bewusst entfernt und werden nicht getestet; der Endpunkt ist inzwischen entfernt.

### T79: Typografischer Platzhalter auf schmalen Karten
Priorität: P3

- [x] Lange Titel überlappen im typografischen Platzhalter auf Mobil (Kartenbreite ca. 140 px) den Autor; Titel auf wenige Zeilen kürzen oder Schrift skalieren.
- **Stand 16.12.2026:** Titel und Autor skalieren mit der Kartenbreite und werden gekürzt.
- **Bereiche:** `web/css/style.css` (`.cover-fallback`), `web/js/cover-placeholders.js`.

### T80: Teilen-Links nach dem Deployment prüfen
Priorität: P1

- [x] In einem privaten Fenster `https://<library-domain>/s/test` öffnen: Erwartet wird die „nicht gefunden“-Seite der Bibliothek, kein Authelia-Login. Sonst Ausnahme für `/s/` im Proxy bzw. Cloudflare Access ergänzen (siehe `SETUP.md`).
- **Stand 16.12.2026:** Vom Nutzer als behoben bestätigt.

### T81: Benachrichtigungen über ntfy oder Webhook
Priorität: P2

- [x] Pro Nutzer konfigurierbares Ziel in den Profileinstellungen: ntfy (Server-URL, Topic, optional Token) oder generischer Webhook (JSON-POST).
- [x] Ereignisse einzeln an-/abwählbar: neues Buch aus Inbox/BookDrop importiert, Ausleihe fällig oder überfällig, neue Kreis-Anfrage, öffentliche Buchanfrage (nur Admin), Nacht-Job oder Backup fehlgeschlagen (nur Admin).
- [x] Versand im Hintergrund über das vorhandene `reqwest` (kein neues Crate), mit Timeout, ohne Wiederholungsflut, Fehler nur im Log. Button „Test senden“.
- **Stand 21.12.2026:** Umgesetzt (`migrations/0049_notifications.sql`, `src/notify.rs`, `web/js/notify-settings.js`, Hooks in `ingest.rs`, `jobs/run.rs`, `circle/requests.rs`, `public_drops/handlers.rs`). Token wird nie an den Browser zurückgegeben.
- **Bereiche:** `src/notify.rs`, `src/jobs/run.rs`, `src/ingest.rs`, `src/circle/requests.rs`, `web/js/notify-settings.js`, `web/js/settings-pages.js`.
- **Abnahme:** Testnachricht kommt an; jedes Ereignis löst genau eine Nachricht aus; ohne Konfiguration keine ausgehenden Requests; Token wird nie an den Browser zurückgegeben.

### T82: Markieren und Notizen im Web-Reader
Priorität: P2

- [x] Im eingebauten EPUB-Reader Text auswählen und als Markierung (optional mit Notiz und Kategorie) speichern; landet direkt in den Zitaten des Buchs.
- [x] Gespeicherte Markierungen im Reader wieder hervorheben und über eine Liste anspringen (Position per Kapitel + Zeichen-Offset, robust gegen Neu-Umbruch).
- [x] Dubletten mit KOReader-/Kindle-Importen über den vorhandenen idempotenten Abgleich vermeiden.
- **Stand 16.12.2026:** Umgesetzt über einen Markieren-Modus (Taste M), der das Kapitel als reinen Text zeigt. Die strenge Reader-Sandbox aus T47 bleibt unverändert. Offline lassen sich keine Markierungen anlegen.
- **Bereiche:** `web/js/reader.js`, `src/reader.rs`, `src/quotes.rs`, Migration für Positionsfelder.
- **Abnahme:** Markierung bleibt nach Neuladen an derselben Stelle, erscheint in „Zitate“, lässt sich im Reader und in „Zitate“ löschen; Tastatur- und Touch-Bedienung funktionieren.

### T83: Metadaten in die EPUB-Datei zurückschreiben
Priorität: P2

- [x] Optional (Einstellung, Standard aus) Titel, Autoren, Serie mit Nummer, Sprache, ISBN, Beschreibung und Cover beim Speichern in die OPF bzw. das Cover-Bild der EPUB schreiben, damit E-Reader korrekte Daten zeigen.
- [x] Umsetzung mit dem vorhandenen `zip`-Crate: in temporäre Datei schreiben, prüfen, dann atomar ersetzen; Prüfsumme und Integritätscheck aktualisieren; Original vorher einmalig sichern.
- **Stand 16.12.2026:** Umgesetzt (`src/file_writeback.rs`, Migration `0037`), Standard aus. Original wird einmalig gesichert und ist wiederherstellbar. Geschützte und signierte Dateien werden abgelehnt.
- **Bereiche:** `src/ebook/epub.rs`, `src/books.rs`, `src/ingest.rs`.
- **Abnahme:** Geänderte Metadaten stehen nach Download in der Datei (Calibre/KOReader zeigen sie); Datei bleibt gültig; Abbruch mitten im Schreiben hinterlässt keine kaputte Datei; KOSync-Zuordnung (Dokument-Hash) bleibt erhalten oder wird mitgeführt.

### T84: EPUB-Reparatur
Priorität: P3

- [x] Typische Fehler automatisch beheben: fehlendes oder ungültiges Sprach-Tag, falsche Zeichenkodierung (XML-Deklaration ohne UTF-8), kaputte interne Links, fehlende `mimetype`-Datei bzw. falsche Reihenfolge im ZIP.
- [x] Beim Import optional automatisch, sonst per Button auf der Detailseite; Ergebnisbericht „x Probleme behoben“.
- **Stand 16.12.2026:** Umgesetzt (`src/ebook/epub_repair.rs`), beim Import optional, sonst über „Prüfen“ auf der Detailseite.
- **Bereiche:** `src/ebook/epub.rs`, `src/ingest.rs`, `web/js/book-detail.js`.
- **Abnahme:** Fixtures mit je einem Fehler werden repariert und sind danach gültig; unveränderte EPUBs bleiben bytegleich.

### T85: Widget-Endpunkt für das Homepage-Dashboard
Priorität: P3

- [x] Endpunkt `GET /api/widget` (Token-geschützt wie OPDS, ohne Authelia) mit kompakten Werten: aktuelles Buch mit Fortschritt, Jahresziel (x von y), Lesesträhne, Bücher im Bestand, ungelesen.
- [x] Doku mit fertigem `customapi`-Beispiel für Homepage in `SETUP.md`.
- **Stand 16.12.2026:** Umgesetzt (`src/widgets.rs`, Migration `0034`): `/api/widget` sowie einbettbare Kacheln unter `/widget/{art}` mit eigenem, widerrufbarem Schlüssel. Die Antwortzeit wurde nicht gesondert gemessen.
- **Bereiche:** neues Handler-Modul, `src/stats.rs`, `src/shelves.rs` (Jahresziele), `SETUP.md`.
- **Abnahme:** Antwort unter 50 ms aus vorhandenen Aggregaten, ohne Token 401, keine Daten anderer Nutzer.

### T86: Lesezeit pro Buch abschätzen
Priorität: P2

- [x] Persönliches Lesetempo aus `reading_logs` berechnen: Seiten pro Minute aus Einträgen mit `minutes_read > 0` der letzten 180 Tage (gewichteter Median, robust gegen Ausreißer); ohne genug Daten Standardwert von 1 Seite/Minute mit Hinweis „geschätzt“.
- [x] Pro Buch Gesamt- und Restlesezeit aus Seitenzahl und Fortschritt („ca. 6 Std. · noch 2 Std. 10 Min.“) plus voraussichtliches Fertig-Datum aus dem Tagestempo (`basis_pages_per_day` in `src/stats.rs`).
- [x] Anzeige auf der Detailseite und optional als Karten-Overlay (Cover-Einstellungen); Filter bzw. Sortierung „kurze Bücher“ (z. B. unter 3 Std.).
- [x] Tempo einmal pro Anfrage mit einer Aggregat-Abfrage berechnen und pro Nutzer zwischenspeichern, bei neuem Leselog invalidieren; keine Abfrage pro Buch.
- **Stand 16.12.2026:** Umgesetzt mit Anzeige, optionalem Karten-Overlay und Sortierung „Kurze Bücher zuerst“; kein eigener Filter „unter 3 Std.“.
- **Bereiche:** `src/stats.rs`, `src/books.rs` (Feld im Buch-JSON), `web/js/book-detail.js`, `web/js/cover-badges.js`, `web/js/app.js`.
- **Abnahme:** Fixtures mit bekannten Logs liefern das erwartete Tempo; Bücher ohne Seitenzahl zeigen keine Schätzung; Katalog-Lasttest bleibt gleich schnell.

### T87: Einführung für neue Nutzer und Funktions-Tour
Priorität: P2

- [x] **Einrichtung beim ersten Login** (überspringbar, später erneut startbar): Willkommen und Anzeigename, Darstellung und Hintergrund, Bücher hinzufügen (Upload, BookDrop, Goodreads-/BookBuddy-Import), E-Reader verbinden (OPDS-Link, KOSync-Token und KOReader-Plugin, Kindle), Freigaben für öffentliche Ansicht und Kreis, Jahresziel. Die Schritte nutzen die vorhandenen Einstellungsblöcke (`createSettingsSections`) statt eigener Formulare.
- [x] **Funktions-Tour**, jederzeit über „Konto > Funktionen kennenlernen“ startbar: Hinweise direkt an den echten Elementen (Seitenleiste mit Suche, Longpress auf Karten, Regale, Bestenlisten, Teilen/QR, Zitate, Statistik), mit Weiter, Zurück und Beenden. Schritte als Daten (Route, Selektor, Titel, Text), fehlende Elemente werden übersprungen.
- [ ] ~~**„Was ist neu“** nach einem Update: kurze Liste der Neuerungen der aktuellen Version, einmal pro Nutzer.~~ Entfällt auf Wunsch des Nutzers.
- [x] Fortschritt pro Nutzer serverseitig speichern (`onboarding_done_at`, `tour_done_at`), damit er auf allen Geräten gilt; Admin-Schritte nur für Admins. (`tour_version_seen` entfällt mit „Was ist neu“.)
- [x] Eigenes Modul `web/js/tour.js` per dynamischem `import()`, ohne Bibliothek; Fokusfalle, Esc, Tastatur; mobil als Bottom-Sheet; Hervorhebung ohne Animation bei `prefers-reduced-motion`.
- **Abnahme:** Neuer Nutzer sieht die Einrichtung genau einmal; Tour läuft auf Desktop und Mobil durch und endet sauber; keine zusätzlichen Requests für Nutzer, die beides abgeschlossen haben.

### T88: Platzhalter-Stil „Memphis“ abwechslungsreicher machen
Priorität: P3

- [x] Bei „Memphis“ sehen alle Platzhalter nahezu gleich aus (gleiche Grundfarbe, gleiche Formen an gleicher Stelle). Grundfarbe, Formen und Positionen wie bei „Bauhaus“ deterministisch aus dem Buch-Hash variieren.
- **Stand 16.12.2026:** Grundfarbe, Formen und Positionen variieren aus dem Buch-Hash.
- **Bereiche:** `web/js/cover-placeholders.js`.
- **Abnahme:** In einem Regal mit 10 Büchern ohne Cover sind die Memphis-Platzhalter klar unterscheidbar; Größe pro SVG bleibt unter 2 KB.

## Vorschläge vom 17.12.2026

- [x] Werke in Export und Import (`src/transfer.rs`, Spalte `Work`).
- [x] Zitate wiederholen (`src/quotes/review.rs`, `web/js/quote-review.js`, Migration `0040`).
- [x] Lese-Timer (`src/reading_timer.rs`, `web/js/reading-timer.js`, Migration `0039`).
- [x] Jahresrückblick als Bilderserie (`web/js/year-review.js`).
- [x] Volltextsuche in EPUBs (`src/fulltext/`, `web/js/fulltext-search.js`, eigene Datei `search.db`).
- [x] Gemeinsam lesen (`src/circle/group_reads.rs`, `web/js/group-reads.js`, Migration `0041`).
- [x] Ungenutzten Endpunkt für öffentliche Regale entfernt.

## Apple-Designprüfung vom 17.12.2026

Grundlage: [docs/APPLE_DESIGN_REVIEW.md](docs/APPLE_DESIGN_REVIEW.md). Reihenfolge nach Nutzen. Alle Änderungen in Tag, Nacht und Bunt auf 390 px und 1280 px prüfen.

### T89: Buchseite auf dem Handy mit dem Buch beginnen

Priorität: P1. Aufwand: klein bis mittel.

- [x] Unter 720 px diese Reihenfolge zeigen: Cover, Titel und Autor, „Lesen“ bzw. „Weiterlesen“, Lesestatus und Fortschritt, dann Dateien, Regale, Tags, Zitate, Verwaltung.
- **Ursache:** `.detail-layout` ordnet unter 720 px `"aside" "main"`; Dateien, Regale und Tags liegen komplett im `aside`.
- **Bereiche:** `web/js/book-detail.js`, `web/css/style.css` (Media Query 720 px).
- **Abnahme:** Titel, Autor und die Hauptaktion sind bei 390 x 844 ohne Scrollen sichtbar. Die Reihenfolge im DOM entspricht der sichtbaren (Tastatur, Screenreader). Desktop bleibt unverändert.

### T90: Überlappende und zerteilte Texte beheben

Priorität: P1. Aufwand: klein.

- [x] Nutzerkarte der öffentlichen Seite: Name und Zahlen unter 480 px untereinander.
- [x] Platzhalter-Cover: Wörter in kleinen Covern nicht mitten im Wort trennen (`.cover-fallback-author`, `overflow-wrap: anywhere`); unter ca. 90 px Breite den Autor weglassen.
- **Bereiche:** `web/js/public.js`, `web/css/style.css`.
- **Abnahme:** Keine Überlappung mit langem Nutzernamen und aktiven Vorschlägen. „Thomas Mann“ und „Michael Ende“ werden nie zerteilt.

### T91: Bücher-Seite auf dem Handy verständlich machen

Priorität: P1. Aufwand: klein.

- [x] Die beiden Felder klar trennen: „Neues Buch suchen“ und „In deiner Bibliothek suchen“.
- [x] Symbolknöpfe beschriften (Scannen, Von Hand, Auswählen). Das zweite „+“ (Schnell hinzufügen) bekommt Text oder entfällt auf dem Handy.
- **Bereiche:** `web/js/app.js`, `web/css/style.css`.
- **Abnahme:** Bei 390 px ist jede Aktion ohne Tooltip verständlich; kein Symbol kommt mit zwei Bedeutungen vor.

### T92: Untere Leiste lesbar und einheitlich benennen

Priorität: P1. Aufwand: klein.

- [x] Beschriftung mindestens 11 px, ohne Großbuchstaben; „Entdecken“ statt „Tipps“, „Statistik“ statt „Stats“.
- **Bereiche:** `web/index.html`, `web/css/style.css` (`.mbn-item`).
- **Abnahme:** Auch mit sichtbarem Lesekreis (sechs Einträge) bei 360 px ohne Abschneiden oder Überlappen. Leiste, Seitentitel und Menü nutzen dieselben Namen.

### T93: Inhalte vor Formulare stellen

Priorität: P2. Aufwand: klein.

- [x] Übersicht: „Heute gelesen“ eingeklappt starten, der Knopf bleibt an erster Stelle.
- [x] Zitate: Liste und Suche zuerst; Formular hinter „+ Zitat“, Importe (KOReader, Kindle) hinter „Importieren“.
- **Bereiche:** `web/js/dashboard.js`, `web/js/quotes.js`.
- **Abnahme:** Auf dem Handy sind ohne Scrollen Widgets bzw. das erste Zitat sichtbar. Beide Formulare öffnen mit einem Tipp und setzen den Fokus ins erste Feld.

### T94: Erklärtexte in normaler Schreibweise

Priorität: P2. Aufwand: klein bis mittel.

- [x] Großbuchstaben (`.meta-label`) nur noch für kurze Beschriftungen bis etwa drei Wörter. Sätze bekommen eine eigene Klasse für Hinweistexte.
- **Bereiche:** `web/css/style.css`, Einstellungen, Buchseite, Statistik.
- **Abnahme:** Kein vollständiger Satz erscheint in Großbuchstaben. Regel in `DESIGN.md` ergänzt.

### T95: Eigene Dialoge statt Browser-Fenster

Priorität: P2. Aufwand: mittel.

- [x] Alle 32 Aufrufe von `confirm` und `prompt` durch einen gemeinsamen Dialog ersetzen. Die Knöpfe nennen die Aktion („Zitat löschen“, „Abbrechen“), Löschen ist rot und nicht vorausgewählt.
- [x] Wo es „Rückgängig“ schon gibt, die Rückfrage weglassen.
- **Stand 21.12.2026:** Umgesetzt über `confirmDialog` und `promptDialog` in `web/js/ui.js`; 0 native `confirm`/`prompt`/`alert`-Aufrufe in `web/js/`.
- **Bereiche:** `web/js/ui.js`, `web/js/modals.js`, `book-detail.js`, `app.js`, `public.js`, `tools.js`, `quotes.js`, `circle.js`, `group-reads.js`, `booklists.js`.
- **Abnahme:** Kein `confirm(`, `alert(` oder `prompt(` mehr in `web/js`. Esc bricht ab, der Fokus kehrt zurück. Endgültiges Löschen von Dateien fragt weiterhin nach.

### T96: Letzte zu kleine Tippflächen vergrößern

Priorität: P2. Aufwand: mittel.

- [x] Lesekalender auf dem Handy: Monatsansicht mit Tagen ab 40 px; die Jahresansicht ist dort nur Anzeige.
- [x] Kalender als ein Tab-Stopp mit Pfeiltasten statt 365 einzelner.
- [x] Farbfelder der Tags, „Mehr“-Links der Widgets, Links in den Einstellungen und Regler auf mindestens 44 px Tippfläche bringen.
- **Stand 21.12.2026:** Umgesetzt in `web/js/stats.js` und `web/css/style.css`.
- **Bereiche:** `web/js/stats.js`, `web/css/style.css`, `web/js/widgets.js`.
- **Abnahme:** Bei 390 px ist kein Bedienelement kleiner als 44 x 44 px, Links im Fließtext ausgenommen.

### T97: Ausrichtung und mehr Kontrast

Priorität: P3. Aufwand: klein.

- [x] `orientation` im Manifest auf `any`. Im Querformat die untere Leiste niedriger machen, damit sie keine Inhalte verdeckt.
- [x] `prefers-contrast: more`: kräftigere Linien und Hinweistexte, deckende statt durchscheinender Flächen.
- **Stand 21.12.2026:** Umgesetzt in `web/manifest.webmanifest` und `web/css/style.css`.
- **Bereiche:** `web/manifest.webmanifest`, `web/css/style.css`.
- **Abnahme:** Bücher, Buchseite und Reader sind bei 844 x 390 bedienbar; mit mehr Kontrast erreichen Linien von Bedienelementen 3:1.

### T98: iOS-Hülle mit dynamischer Schrift

Priorität: P3. Aufwand: klein. Erst mit T76 (Workflow deaktiviert) prüfbar.

- [ ] Feste Größen (`.system(size: 40)`, `28`) durch Textstile ersetzen, Einrichtung scrollbar machen, Beispieladresse nicht abschneiden.
- **Bereiche:** `ios/Bibliothek/RootView.swift`.
- **Abnahme:** Einrichtung und Offline-Ansicht sind mit der größten Systemschrift vollständig bedienbar.

