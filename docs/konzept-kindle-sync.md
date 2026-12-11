# Konzept: Lesefortschritt zwischen Online-Reader und Kindle (T28)

Stand: 11.12.2026. Status: **Entwurf zur Abstimmung**, noch nichts umgesetzt.

## Frage

Kann der eingebaute EPUB-Reader (`#/read/...`) seinen Fortschritt mit einem Kindle austauschen, in beide Richtungen?

## Kurzantwort

- **Mit dem Original-Kindle (ohne Jailbreak): nicht verlässlich.** Amazon bietet für Whispersync keine öffentliche Schnittstelle. Es gibt nur rückentwickelte, private Zugänge, die Amazon-Sitzungscookies brauchen und bei Änderungen von Amazon brechen.
- **Mit KOReader auf dem Kindle: ja.** Die App hat bereits einen KOSync-Server (`/koreader`) und OPDS. Es fehlt nur die Übersetzung zwischen KOReader-Prozent und Reader-Kapitel.

## Optionen

| Option | Richtung | Aufwand | Risiko | Empfehlung |
| --- | --- | --- | --- | --- |
| A. KOReader auf dem Kindle (Jailbreak) + vorhandenes KOSync | beide | gering bis mittel | Jailbreak liegt beim Nutzer; Firmware-Updates können ihn blockieren | **empfohlen** |
| B. Whispersync über private Amazon-API | beide, wenn sie funktioniert | hoch | Amazon-Zugangsdaten auf dem Server, keine Stabilität, Nutzungsbedingungen | nicht empfohlen |
| C. Goodreads als Umweg | keine | entfällt | Goodreads vergibt seit Dezember 2020 keine API-Schlüssel mehr | entfällt |
| D. Manuell / Kindle-Dateien | Kindle nach App, grob | gering | keine | ergänzend |

### A. KOReader auf dem Kindle

- Für viele Kindle-Modelle gibt es 2026 Jailbreaks (z. B. „Véra“ für aktuelle Firmware, WinterBreak/Nosebleed für ältere). Ob es für ein Gerät geht, hängt von Modell und Firmware ab; ein Update kann den Weg verschließen.
- Bücher kommen per OPDS (`/opds/u/{token}`) auf den Kindle, Fortschritt per KOSync zurück. Weil KOReader dieselbe EPUB-Datei öffnet, passt der Dokument-Hash.
- **Lücke heute:** KOSync speichert `percentage` und setzt `reading_states.current_page`, aber nicht `current_chapter`. Der Online-Reader arbeitet mit Kapiteln. Folgen:
  - Der Online-Reader startet nach KOReader-Lesen beim alten Kapitel.
  - Die Konflikterkennung aus T07 vergleicht Kapitel und sieht neueren KOReader-Fortschritt deshalb nicht als Konflikt.
- **Vorschlag zur Umsetzung (gehört zu T25):**
  1. Beim Lesen der EPUB-Struktur die Zeichenzahl je Kapitel bestimmen (liegt in `reader.rs` ohnehin vor) und daraus Kapitelgrenzen in Prozent berechnen.
  2. KOSync-Push: Prozent in Kapitel umrechnen und `current_chapter` mitsetzen.
  3. Online-Reader-PUT: Kapitel in Prozent umrechnen und als KOSync-Stand für das Dokument hinterlegen, damit KOReader beim nächsten Abruf dorthin springt. KOReader springt dann an den Kapitelanfang (Genauigkeit: Kapitel, nicht Seite).
  4. Konfliktregel aus T07 auf „Serverstand neuer und Prozent weicht um mehr als ein Kapitel ab“ erweitern.
- Grenzen: Kapitelgenau, nicht seitengenau. Nur EPUB (der Online-Reader kann kein MOBI/AZW3).

### B. Whispersync über private API

- Es gibt Bibliotheken, die Amazons private Kindle-Schnittstellen nachbauen. Sie brauchen Browser-Cookies und ein Geräte-Token des Amazon-Kontos und teils einen zusätzlichen TLS-Proxy, weil Amazon Clients am TLS-Fingerabdruck erkennt.
- Fortschritt liegt dort in Amazon-„Positionen“ der von Amazon konvertierten Datei, nicht in EPUB-Kapiteln. Eine Zuordnung wäre nur ungefähr.
- Gegen eine Umsetzung sprechen: Amazon-Zugangsdaten auf dem eigenen Server, keine Zusage zur Stabilität, mögliche Kontosperre, Konflikt mit dem Grundsatz „keine Umgehung von Anbieter-Schutzmaßnahmen“.

### D. Manuell und über Kindle-Dateien

- „Heute gelesen“ und der manuelle Fortschritt in der App funktionieren schon heute.
- `My Clippings.txt` (bereits für Zitate importiert) enthält Positionen von Markierungen, aber keinen Lesefortschritt. Daraus ließe sich höchstens „zuletzt markiert bei ...“ ableiten.

## Zur Abstimmung

1. Ist auf dem Kindle KOReader installiert oder ein Jailbreak gewünscht? Welches Modell, welche Firmware?
2. Reicht kapitelgenaue Synchronisation?
3. Kommen die Bücher per OPDS auf den Kindle oder per „Send to Kindle“? Nur bei OPDS/derselben Datei ist der Abgleich verlässlich.
4. Soll Option B trotz der Risiken weiter untersucht werden? Empfehlung: nein.

Unabhängig von der Kindle-Frage sollte Schritt 2 aus Option A (Prozent in Kapitel umrechnen) umgesetzt werden, damit Online-Reader und KOReader-Geräte zusammenpassen und die Konflikterkennung greift.

## Quellen

- Goodreads: keine neuen API-Schlüssel seit 08.12.2020, <https://www.goodreads.com/api>
- Private Kindle-API-Bibliothek (Cookies, Geräte-Token, TLS-Proxy): <https://socket.dev/npm/package/kindle-api>
- Rückentwicklung von Whispersync: <https://ptbrowne.github.io/posts/whispersync-reverse-engineering>
- Véra-Jailbreak für aktuelle Kindles (August 2026): <https://blog.the-ebook-reader.com/2026/08/11/new-vera-jailbreak-released-for-latest-kindles-with-current-software/>
- Jailbreak-FAQ (kein Downgrade auf Stock-Firmware): <https://kindlemodding.org/jailbreaking/jailbreak-faq>
