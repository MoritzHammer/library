# RULES.md: feste Werte und Regeln

Verbindlich für jede App mit diesem Kit. Entscheidungen zu Aufbau und Sicherheit stehen in `ARCHITEKTUR.md` daneben (im Kit-Repo unter `docs/`), das Warum und die Seitenmuster in `docs/DESIGN.md` im Kit-Repo. Bei Widerspruch gilt diese Datei.

**Geprüft** heißt: `kit/check.mjs`, der Server oder die Browser-Tests lehnen Verstöße ab. Alles andere prüfst du selbst.

## 1. Feste Werte

| Was | Erlaubt |
| --- | --- |
| Abstand | `--space-1` bis `--space-7`: 4, 8, 12, 16, 20, 24, 36 px. Dazu 1 und 2 px für Feines. |
| Schrift | `--text-xs` 0,6875 · `--text-sm` 0,8125 (ab 961 px 0,875) · `--text-md` 0,9375 · `--text-lg` 1,0625 rem, Titel `--title-sm/md/lg` |
| Breite | Seite bis `--wrap-max` 1360 px, Listen und Text bis `--measure` 760 px (`.narrow`) |
| Breakpoints | 640, 960, 1200 px. Ab 641 stehen Liste und Inhalt nebeneinander, bei 960 wechselt die Navigation zwischen Handy und Desktop, ab 1201 ist die Seitenleiste offen. |
| Radius | `--radius-sm` 2 px (Karten, Badges), `--radius-md` 4 px (Knöpfe, Felder, Panels) |
| Tippfläche | `--tap`: 44 x 44 px, ab 961 px mit der Maus 36 x 36 px. Nie eine feste Zahl schreiben. |
| Dialog | 480, 820 oder 1120 px breit, ab 640 px abwärts Blatt von unten |
| Ebenen | 0 bis 4 innerhalb einer Karte, sonst `--z-sticky` 20, `--z-sidebar` 60, `--z-header` 90, `--z-nav` 100, `--z-sheet` 125, `--z-dialog` 200, `--z-toast` 300, `--z-lock` 400 (nur App-Sperre) |
| Bild einer Karte | 2:3 mit `.poster` |

| Farbe | Bedeutung |
| --- | --- |
| Rot | aktiv, Fokus, Fortschritt, Gefahr |
| Blau | in Arbeit, Information |
| Gelb | hinzufügen, Bewertung, Hervorhebung |
| Grün | erledigt, verbunden |

Text auf Rot, Blau und Grün ist `--on-color`, auf Gelb `--on-yellow`.

## 2. Oberfläche

1. Farben, Größen, Abstände und Ebenen nur über Tokens. **Geprüft.**
2. Höchstens ein gefüllter Hauptknopf und 25 Bedienelemente im ersten Blick. Ein Raster mit Pfeiltasten (`role="grid"`), etwa ein Kalender, zählt als eines. **Geprüft.**
3. Genau eine `h1` je Ansicht, kein seitliches Scrollen ab 320 px, Kontrast 4,5:1 in Tag und Nacht, Name der App und Ziele der Navigation einzeilig. **Geprüft** am Handy, am Tablet (820 und 1024 px) und am Desktop.
4. Inhalt vor Eingabe: Keine Seite beginnt mit einem Formular. Ausnahme ist die Suche.
5. Navigation nach Abschnitt 3, Einstellungen nach Abschnitt 4.
6. Rückgängig statt Rückfrage. `confirmDialog` nur, wenn es kein Zurück gibt, und der Knopf nennt die Aktion.
7. Großbuchstaben nur in Titeln. Texte deutsch, in Du-Form, ohne Gedankenstriche (Zeichen **geprüft**).
8. Kein Glas, Farbverlauf oder Schatten im Inhalt (Glas und Verlauf **geprüft**), keine Karte in einer Karte. Verläufe und Muster gibt es nur hinter der ganzen Seite, aus `backgrounds.css` und `bunt.css`.
9. Die Seitenleiste gibt es nur ab 961 px, bis 1200 px startet sie zugeklappt. Sie zeigt nur, was zur offenen Seite passt. Alles darin ist am Handy über die Hauptziele erreichbar.
10. Bunt ändert nur Farben, nie Anordnung oder Größe. Eigene Bausteine nehmen dafür `--bunt-surface-*`, `--bunt-paper-*` und `--bunt-border-*`.
11. Fremdes HTML wie Buchkapitel läuft nur im Rahmen aus `reader.js`, nie direkt in der Seite.
12. Icons fremder Dienste sind die echten, nicht nachgezeichnet.
13. Zeilen mit einem Wert rechts stehen in `.narrow`, sonst liegen Titel und Wert am Desktop zu weit auseinander. Raster aus Bildern und Diagrammen nutzen die ganze Breite.
14. Bleibt neben dem Hauptinhalt Platz, kommt Ergänzendes ab 641 px in die Nebenspalte (`.split`), statt darunter.
15. Drei Knopfstufen: gefüllt für die eine Hauptaktion, mit Rahmen für das Übliche, `.btn--quiet` für Seltenes und Wege zu anderen Seiten. Ein Filter und ein Weg sehen nie gleich aus.
16. Glas haben nur Kopfzeile, untere Leiste und Meldungen. Dialoge sind deckend.
17. Formen aus `shapes.js` stehen nur für fehlende Bilder und auf leeren Seiten. Eine leere Seite nennt den nächsten Schritt.
18. Auf einem Bild liegt höchstens ein Zeichen, nie im oberen Drittel, dort steht meist der Titel (`.poster .badge` **geprüft**). Der Zustand steht als Text darunter.
19. Am Handy ist eine Seite höchstens sechs Bildschirme lang, danach kommen „Alle ansehen“ oder Unterseiten. **Geprüft** bei 390 px. Ausnahme sind Listen, die beim Scrollen nachladen.
20. Jede App hat ein eigenes Zeichen aus den Formen des Kits. `new-app.mjs` berechnet es aus dem Namen, `tools/mark.mjs` auf Wunsch neu. Farben, Schrift und Papier bleiben überall gleich.

### Diagramme

Nur aus `charts.js`, keine Bibliothek. Die Einheit steht im Titel oder an der Zahl. Farben: Blau für Mengen, Grün für Erledigtes, Gelb nur für Bewertungen. Rot gibt es nicht, es heißt aktiv oder Gefahr.

| Frage | Baustein |
| --- | --- |
| Wie viel insgesamt? | `kpis`, höchstens vier |
| Wie entwickelt es sich? | `columnChart`, blau |
| Was kommt am häufigsten vor? | `barList`, höchstens zehn |
| An welchen Tagen? | `yearHeatmap`, grün |

### Regal

- `shelf.js` zeigt eine Auswahl, kein Verzeichnis: zum Anschauen und Verschicken. Zum Arbeiten bleibt das Raster oder die Liste.
- Bücher stehen als Buchrücken im Regal, Filme und Serien als DVD-Hüllen (`look: 'dvd'`).
- Ein Punkt steht für einen Stern, Gelb für fünf Sterne: beim Buch das Lesezeichen, bei der Hülle der Aufkleber. Die Breite zeigt beim Buch den Umfang. Hüllen sind gleich breit, ab vier Stunden werden sie zur breiteren Box. Die Farbe der Rücken bedeutet nichts.
- Jeder Rücken ist einzeln wählbar. Weil schmale Rücken unter `--tap` liegen, gehören die Pfeilknöpfe neben dem gewählten Werk immer dazu.
- Das Poster (`shelf-poster.js`) zeigt dasselbe Regal ohne Bedienung. Format, Ausrichtung und helles oder dunkles Papier wählt der Nutzer, alles andere ergibt sich aus der Anzahl der Werke.
- Ein Werk trägt die Farbe, die seinem Cover am nächsten kommt. Gelb gehört den fünf Sternen und ist nie die Farbe eines Rückens, einer Hülle oder einer Stirnseite.
- Bücher sind verschieden hoch, jedes immer gleich. Hüllen sind alle gleich hoch.
- Die Reihenfolge wählt jeder Betrachter. Der verschickte Link behält die des Besitzers.
- Der Jahresrückblick steht nur unter einem Jahr, nie unter einer anderen Auswahl.
- Stehen Bücher und Filme in einem Regal, behält jedes seine Gestalt und seine Einheit. Seiten und Minuten werden nie zusammengezählt.
- Im Vergleich steht Gelb für das, wofür beide fünf Sterne geben.
- Was auf einem Wunschregal reserviert ist, zeigt die Seite erst nach einer Rückfrage.
- Öffentlich wird ein Regal erst nach der Vorschau und mit einem eigenen Schritt.

### Handy-Gefühl

- Langer Druck (`onLongPress` aus `touch.js`) ist eine Abkürzung. Jede Aktion daraus gibt es auch auf einem sichtbaren Weg. Rechtsklick und Kontexttaste tun dasselbe.
- Vibration (`haptic`) nur nach einer eigenen Berührung, wenn etwas erledigt ist oder schiefgeht. Nie als einziges Zeichen.
- Im Querformat hält alles Abstand zur Kamera-Aussparung. Eigene Elemente am Rand nehmen `max(var(--space-4), env(safe-area-inset-left))`.

### Einrichtung und Tour

- Höchstens sechs Schritte, jeder überspringbar. Nichts davon ist nur dort einstellbar.
- Schließen heißt später, frühestens am nächsten Tag. „Nicht mehr anzeigen“ gilt auf allen Geräten.
- Die Tour zeigt echte Elemente, höchstens zwölf, je ein bis zwei Sätze. Beides startet jederzeit unter Hilfe.

### Benachrichtigungen

- Nur für Dinge mit Termin oder für Ereignisse, die der Nutzer nicht selbst ausgelöst hat. Jedes Thema ist abschaltbar, die Ruhezeit gilt immer.
- Höchstens zwei Knöpfe. Ein Knopf erledigt etwas, das sich in der App zurücknehmen lässt, und löscht nie.

### Offline eintragen

- `sendOrKeep` nur für Änderungen, die auch Stunden später noch richtig sind: eintragen, abhaken, bewerten. Nicht für Löschen, Import, Freigaben und alles, dessen Antwort die Ansicht sofort braucht.
- Wartendes steht sichtbar in der Liste (`pending`, Badge „Wartet“) und im Streifen unter der Kopfzeile.

## 3. Navigation und Menüs

### Hierarchie

Fünf Ebenen. Jede hat genau ein Bedienelement, und keine Ebene wird übersprungen.

| Ebene | Frage | Element | Adresse |
| --- | --- | --- | --- |
| 1 Hauptziel | Wo in der App bin ich? | `.nav-tab` oben, `.bottom-nav` am Handy | `#/ziel` |
| 2 Unterseite | Welches Objekt, welche Einstellung? | Zeile oder Karte, zurück mit „← Zielname“ | `#/ziel/id` |
| 3 Teil | Welcher Teil dieses Objekts? | Inhalts-Tabs aus `tabs.js`, drei bis fünf | `?teil=` |
| 4 Ansicht | Wie filtere oder ordne ich diese Liste? | `.seg-group` | bei Bedarf |
| 5 Aufgabe | Was tue ich gerade? | Dialog aus `ui.js`, nie zum Navigieren | keine |

- Teile stehen vom Häufigsten zum Seltensten. Der letzte heißt „Verwaltung“ und enthält Seltenes und Löschen.
- Mehr als fünf Teile oder sehr ungleich wichtige: keine Tabs, sondern eine Zeilenliste mit Unterseiten oder aufklappbare Blöcke (`.fold`).
- Nie zwei Tab-Leisten derselben Art übereinander.

### Untere Leiste am Handy

Drei bis fünf feste Ziele, bei großen Apps genau diese fünf. Höchstens fünf und „Mehr“ zuletzt sind **geprüft**.

| Platz | Ziel | Bibliothek | Filme |
| --- | --- | --- | --- |
| 1 | Übersicht: was ist gerade dran | Übersicht | Übersicht |
| 2 | Sammlung: das Hauptobjekt der App | Bücher | Filme |
| 3 | Suche | Suche | Suche |
| 4 | Zweitwichtigstes, täglich gebraucht | Entdecken | Tagebuch |
| 5 | Mehr | Mehr | Mehr |

- In die Leiste kommt, was man fast täglich öffnet. Kleine Apps lassen Plätze weg, die Reihenfolge bleibt.
- Nie in die Leiste: Einstellungen, Konto, Hinzufügen, Verwaltung.
- Die Ziele wechseln nicht je nach Zustand und heißen überall gleich: Leiste, Kopf, Seitentitel, Suche.
- Die Suche ist überall `#/suche` aus `search.js` und findet Inhalte, Seiten und Einstellungen.
- Zweimal auf die Lupe tippen öffnet überall die Suche und wählt das Suchfeld aus, man kann sofort tippen. Ist die Suche schon offen, reicht ein Tipp. Das macht `initShell()` für jeden Link auf `#/suche`, das Feld ist `input type="search"` in `#view-root`.
- Alles, was keinen Platz hat, gehört zu „Mehr“. Dort bleibt die Markierung, auch auf den Unterseiten (macht `router.js`).

### Seite „Mehr“

Eine ruhige Zeilenliste aus `more.js`, kein Menü, das sich darüberlegt. Reihenfolge:

1. Konto: Name, führt zu Einstellungen, Konto (fest)
2. Weitere Ziele, die am Desktop oben stehen, zum Beispiel Statistik oder Zitate
3. Verwalten: Listen und offene Dinge mit Anzahl, zum Beispiel Vorschläge oder Tags
4. Darstellung, Einstellungen, Abmelden (fest)

Ist dort etwas offen, bekommt „Mehr“ nur einen Punkt (`setMoreDot`), die Zahl steht in der Zeile.

### Wo welches Menü sitzt

| Was | Desktop ab 961 px | Handy |
| --- | --- | --- |
| Hauptziele | Kopfzeile Mitte, dazu die Ziele aus Gruppe 2 von „Mehr“ | Untere Leiste |
| Hinzufügen | Gelber Knopf in der Kopfzeile | Gelber Knopf in der Kopfzeile |
| Konto und Einstellungen | Name rechts in der Kopfzeile (`.user-pill`), dazu Zeile in der Seitenleiste | „Mehr“ |
| Suche | Ziel in der Kopfzeile, Taste „/“ | Ziel in der unteren Leiste |
| Modus Tag, Nacht, Bunt | Seitenleiste und Einstellungen | „Mehr“ und Einstellungen |
| Filter und Ansicht | Über der Liste oder in der Seitenleiste | Über der Liste, viele Filter als Dialog |
| Aktionen an einem Objekt | Auf seiner Seite, Seltenes im Teil „Verwaltung“ | Genauso |
| Abmelden | Einstellungen, Konto | „Mehr“ und Einstellungen, Konto |

Kein Hamburger-Menü und kein Ziel „Mehr“ in der Kopfzeile: Am Desktop ist Platz für alles.

### Tastenbefehle

Nur aus `shortcuts.js`. Fest sind „/“ Suche, „n“ Hinzufügen, „t“ Tag oder Nacht, „?“ Übersicht. Ziele liegen auf „g“ und dem Anfangsbuchstaben. Jeder Befehl hat auch einen sichtbaren Knopf.

## 4. Einstellungen

Eine Liste mit Unterseiten aus `settings.js`, kein Dialog und keine lange Seite.

**Aufruf:** überall dieselben Adressen. `#/settings` ist die Liste, `#/settings/<seite>` eine Unterseite, `?sec=<block>` springt zu einem Block und klappt ihn auf. Erreichbar nach der Tabelle in Abschnitt 3.

**Aufbau:** Bis 640 px sieht man die Liste oder eine Unterseite mit „← Einstellungen“. Darüber steht die Liste links und die Seite rechts, ohne Auswahl ist es „Konto“. Unbekannte Seiten führen zur Liste.

| Reihenfolge | Seite | Pflicht | Wert in der Liste | Inhalt |
| --- | --- | --- | --- | --- |
| 1 | Konto | ja, **geprüft** | Name oder Sichtbarkeit | Profil, Freigaben, App-Sperre, Zugangsschlüssel, zuletzt Abmelden und darunter zugeklappt Konto löschen |
| 2 | Darstellung | ja, **geprüft** | Modus | Modus, Hintergrund, Optionen der Karten, Seitenleiste (nur Desktop), Vibration |
| 3 | Werkzeuge | sobald es eines gibt | Zustand, etwa „3 ohne Cover“ | **Alle** Werkzeuge: Aufräumen, Zusammenführen, Papierkorb, Speicher, Import, Export |
| 4 | Eigene Seiten | nein | Zustand, etwa „Verbunden“ | Benachrichtigungen (`notifyPage`), Geräte und Verbindungen |
| 5 | Hilfe | ja, **geprüft** | Version | Erste Schritte, Einrichtung und Tour, Tastenbefehle (nur Desktop), zuletzt Version |
| 6 | Verwaltung | ja, **geprüft**, nur Admin | Offene Aufgaben | Sicherungen, nächtliche Aufgaben, was alle Nutzer betrifft |

„Geprüft“ heißt hier: Ohne die Seite startet die App nicht.

- Werkzeuge liegen nur auf dieser einen Seite. Sie heißt „Werkzeuge“ oder nach den Daten der App, zum Beispiel „Bibliothek“.
- Jede Zeile zeigt rechts, was gerade gilt.
- Ein Block ist ein Thema in einem Panel: Titel, ein kurzer Satz, Bedienelement. Seine `id` beginnt mit `sec-`.
- Das Häufigste ist sichtbar. Werkzeuge und Seltenes sind zugeklappt (`fold`) und laden erst beim Öffnen.
- Alles wirkt sofort. Schalter speichern mit `bindSwitch`, bei einem Fehler springen sie zurück. „Speichern“ gibt es nur bei mehreren Textfeldern.
- Verwaltung sehen andere gar nicht, und der Server lehnt sie zusätzlich ab (`require_admin`).

| Einstellung | Bedienelement |
| --- | --- |
| An oder aus | `.checkbox-row` |
| Eine von zwei bis vier kurzen | `.seg-group` |
| Eine von vielen | `.select`, bei Bildern Kacheln mit Vorschau |
| Zahl in einem Bereich | `.range` mit Wert im Etikett |
| Aktion | `.btn`, Gefährliches `.btn--danger` am Ende des Blocks |

## 5. Regeln aus den größten Problemen der Bibliothek

| Problem dort | Regel hier | Umgesetzt in |
| --- | --- | --- |
| Späte Antworten überschrieben die neue Ansicht | Ansichten schreiben nur in ihr `root` und geben `signal` an `api.get` weiter | `router.js` |
| Nach Updates liefen alte und neue Skripte gemischt | Version und Dateiliste kommen aus dem Inhalt der Dateien. Der Server hängt die Version an jede Adresse von `.js` und `.css`, auch in `import`. Adressen deshalb ausgeschrieben in Anführungszeichen, nicht zusammengesetzt | `assets.rs`, `sw-core.js` |
| Die App startete langsam, weil sie bei jedem Öffnen alle Dateien beim Server erfragte | Seite, Skripte und Styles kommen aus dem Speicher, immer eine vollständige Version. Nach einem Update zeigt das erste Öffnen noch die alte, das nächste die neue. **Geprüft.** | `sw-core.js`, `start.mjs` |
| Geschützte Daten lagen im Offline-Speicher | Nur Pfade in `apiCache`, geleert bei 401, 403, Umleitung zur Anmeldung und Nutzerwechsel | `sw-core.js` |
| Zugriff auf fremde Daten | `/api` liegt immer hinter der Anmeldung, jede Abfrage filtert nach `user.id`, jeder Bereich hat den Test mit zwei Nutzern | `auth.rs`, `testing.rs` |
| HTTP 500 bei gleichzeitigem Schreiben | Schreibtransaktionen nur mit `begin_write`. **Geprüft.** | `db.rs` |
| Datenverlust beim Löschen und bei Updates | Löschen setzt `deleted_at`. Vor jeder Migration entsteht eine Sicherung. Dateien erst löschen, wenn die Kopie vollständig ist. | `db.rs` |
| Fehlendes Maskieren in HTML | HTML nur mit ``render(el, html`…`)``. **Geprüft.** | `dom.js` |
| `confirm` und `prompt` des Browsers | Dialoge und Meldungen nur aus `ui.js`. **Geprüft.** | `ui.js` |
| Riesige Dateien, doppelte Helfer | Höchstens 600 Zeilen je Datei, Helfer aus dem Kit. **Geprüft.** | `check.mjs` |
| Fehlende Tokens, `style`-Attribute überall | `style`-Attribute blockiert die CSP. Berechnete Werte in ``html`…` `` mit `data-vars="--value:${pct}%"`, sonst über `el.style.setProperty('--value', …)`. **Geprüft.** | `server.rs`, `dom.js` |

## 6. Ausnahmen und Änderungen

- Jede App ruft `designTests` aus `kit/design.mjs` mit ihren Hauptseiten auf. **Geprüft.**
- `check.mjs` meldet, wenn das Kit der App zwei oder mehr Zwischenversionen zurückliegt. Der Hinweis lässt nichts scheitern.
- Ausnahme in einer Zeile: Kommentar `kit-ok: Grund` in derselben Zeile. Ohne Grund gilt sie nicht.
- Altlasten einer umgestellten Seite: `node kit/check.mjs --write-baseline` schreibt `kit.baseline.json` (Hugo-Seiten: `node themes/bauhaus-kit/check.mjs . --write-baseline`). Bekannte Verstöße blockieren dann nicht mehr, neue schon. Abbauen und die Datei neu schreiben.
- `kit/` und `web/kit/` nie in der App ändern. **Geprüft** über `kit.lock.json`.
- Neues kommt erst ins Kit, wenn eine zweite App es braucht.
