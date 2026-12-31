# DESIGN.md: Designsprache der Bibliothek

> **Für wen:** Dieses Dokument richtet sich an Claude (und andere KI-Agenten), die entweder an der Bibliothek weiterbauen oder ein **neues Projekt in exakt derselben Designsprache** aufsetzen. Es beschreibt nicht nur, *wie* die Oberfläche aussieht, sondern *warum*, *in welcher Rangfolge* Entscheidungen getroffen werden und *welche Muster* für Tabs, Übersichten, Einstellungen und Hierarchie gelten.
>
> **Quelle der Wahrheit:** Das Bauhaus-Kit (`web/kit/css/`: Tokens, Komponenten, Shell, Bunt, Hintergründe, Seitenleiste, Reader; Regeln in `kit/RULES.md`), `web/css/` (eigene Styles der Bibliothek), `web/index.html` (App-Shell), `web/js/*.js` (Aufbau der Seiten). Wenn dieses Dokument und der Code sich widersprechen, gilt der Code, und dieses Dokument wird nachgezogen.
>
> **Stand:** 31.12.2026, Version 0.7.0 mit Bauhaus-Kit 0.13.0. `tests/e2e/design.spec.mjs` misst die Regeln des Kits auf elf Seiten in fünf Größen, bei Tag und Nacht. Die Bilder in `docs/screenshots/` stammen teilweise von **vor** dem Handy-Umbau (v0.3.29) (Großbuchstaben überall, sechs Ziele in der unteren Leiste, Schnell-Hinzufügen-Leiste auf dem Handy). Bei Abweichungen gelten die Regeln hier, nicht die Bilder.

---

## Inhalt

0. [So benutzt du dieses Dokument](#0-so-benutzt-du-dieses-dokument)
1. [Design-Read und Regler](#1-design-read-und-regler)
2. [Grundsätze in Rangfolge](#2-grundsätze-in-rangfolge)
3. [Design-Tokens](#3-design-tokens)
4. [Typografie](#4-typografie)
5. [Raster, Abstände, Breiten, Breakpoints](#5-raster-abstände-breiten-breakpoints)
6. [Formen, Linien, Flächen, Glas](#6-formen-linien-flächen-glas)
7. [Bewegung](#7-bewegung)
8. [App-Shell und Ebenen](#8-app-shell-und-ebenen)
9. [Navigation und Informationsarchitektur](#9-navigation-und-informationsarchitektur)
10. [Hierarchie innerhalb einer Seite](#10-hierarchie-innerhalb-einer-seite)
11. [Tabs: vier Arten, klare Regeln](#11-tabs-vier-arten-klare-regeln)
12. [Übersichten und Seitentypen](#12-übersichten-und-seitentypen)
13. [Einstellungen](#13-einstellungen)
14. [Komponenten-Katalog](#14-komponenten-katalog)
15. [Datenvisualisierung](#15-datenvisualisierung)
16. [Rückmeldung, Zustände, Fehler](#16-rückmeldung-zustände-fehler)
17. [Sprache und Texte](#17-sprache-und-texte)
18. [Barrierefreiheit](#18-barrierefreiheit)
19. [Darstellungszustand und Persistenz](#19-darstellungszustand-und-persistenz)
20. [Logo und Symbole](#20-logo-und-symbole)
21. [Verbote](#21-verbote)
22. [Übertragung auf ein neues Projekt](#22-übertragung-auf-ein-neues-projekt)
23. [Abnahme-Checkliste](#23-abnahme-checkliste)
24. [Datei-Landkarte](#24-datei-landkarte)

---

## 0. So benutzt du dieses Dokument

**Wenn du an der Bibliothek arbeitest:**
- Lies Abschnitt 2 (Grundsätze) und 21 (Verbote) vor jeder UI-Änderung.
- Verwende ausschließlich vorhandene Klassen und Tokens aus Abschnitt 3 und 14. Neue Klassen nur, wenn es keine passende gibt, und dann im Stil der Nachbarn (gleiche Abstände, gleiche Radien, gleiche Token).
- Prüfe am Ende gegen Abschnitt 23 (Abnahme-Checkliste).

**Wenn du ein neues Projekt in dieser Designsprache baust:**
- Folge Abschnitt 22 Schritt für Schritt. Er sagt dir, was du wörtlich übernimmst (Tokens, Schriften, Shell, Basiskomponenten) und was du für die neue Domäne neu entwirfst (Navigationsziele, Widgets, Inhaltsteile).
- Übernimm die *Struktur* der Muster (Seitenkopf, Tabs, Einstellungsliste, Widget-Raster), nicht die *Inhalte* der Bibliothek.
- Die Designsprache funktioniert nur als Ganzes: warme Papierfläche, harte Haarlinien, drei Bauhaus-Primärfarben sparsam, Display-Schrift nur für Überschriften. Wenn du eines davon weglässt, wirkt das Ergebnis wie eine generische Vorlage.

**Wörter in diesem Dokument:**
- **MUSS / NIE**: harte Regel. Abweichung ist ein Fehler.
- **SOLL**: Standard. Abweichung nur mit Grund, der im Code als Kommentar steht.
- **KANN**: erlaubte Option.

---

## 1. Design-Read und Regler

> Selbst gehostete, persönliche Web-App für technisch versierte Homelab-Nutzer (höchstens fünf Personen), in einer authentischen **Bauhaus- / Swiss-Grid-Sprache**, abgeleitet von `MoritzHammer/info`. Inhalte (bei der Bibliothek: Buchcover) sind der visuelle Mittelpunkt, die Oberfläche tritt zurück.

| Regler | Wert | Bedeutung in der Praxis |
| --- | --- | --- |
| **ENERGIE** | 2 von 3 (ausgewogen) | Selbstbewusste, schmale Display-Überschriften in Großbuchstaben und harte 1-px-Haarlinien, dazu ruhige, warme Flächen (`#F5F2EC` / `#101113`). Farbe ist Akzent, nicht Fläche. |
| **RHYTHMUS** | 2 von 3 (gleichmäßig mit bewussten Brüchen) | Seiten wechseln zwischen dichten Rastern (Cover, KPI-Kacheln), horizontalen Regalen und ruhigen Zeilenlisten. Jede Ansicht hat *einen* Bruch, nicht viele. |
| **BEWEGUNG** | 1 von 3 (ruhig) | Nur Hover- und Druck-Rückmeldung: Cover hebt sich um 2 px, Knöpfe um 1 px, Druck skaliert auf 0,985. Kein Scroll-Kino, nichts hüpft, nichts schwebt. |

**Stimmung in drei Wörtern:** gedruckt, geordnet, warm.
**Vergleich:** eher Museumskatalog oder Fahrplan als App-Store-App.

---

## 2. Grundsätze in Rangfolge

Wenn zwei Regeln kollidieren, gewinnt die weiter oben stehende.

1. **Handy zuerst.** Maßstab ist ein Bildschirm von 390 x 844 px. Der Desktop folgt daraus, nicht umgekehrt. Jede Ansicht wird zuerst für das Handy entworfen, dann für Tablet (bis 960 px) und Desktop erweitert.
2. **Ein Bildschirm, eine Aufgabe.** Das Wichtigste steht ohne Scrollen oben. Höchstens **ein gefüllter Hauptknopf** (`.btn--primary` oder `.btn--accent`) pro Ansicht. Seltene Aktionen wandern hinter „Mehr“, in eine Einklappung oder in den Teil „Verwaltung“.
3. **Inhalt vor Eingabe.** Eine Seite beginnt mit dem, was der Nutzer sehen will (Liste, Bücher, Zitate), nicht mit einem Formular. Formulare zum Hinzufügen liegen eingeklappt darunter oder in einem Dialog.
4. **Bedienbar ohne Raten.** Jedes Bedienelement ist mindestens 44 x 44 px groß, hat einen sichtbaren Text oder eine eindeutige, in der ganzen App gleiche Bedeutung (nur Schließen, Zurück, Suche, Mehr dürfen reine Symbole sein) und einen zugänglichen Namen.
5. **Ein Name pro Ding.** Der Name eines Ziels ist in unterer Leiste, Kopfnavigation, Seitentitel, Suche und Tastenbefehl-Übersicht identisch („Statistik“, nie „Stats“ an einer Stelle und „Lesestatistik“ an einer anderen).
6. **Ruhe vor Fülle.** Zusammengehöriges trennt Abstand oder eine Haarlinie, keine zusätzliche Karte. Nie Karte in Karte. Keine Dachzeilen, die nur wiederholen, wo man ist.
7. **Farbe hat Bedeutung.** Rot = Fokus, aktiv, Fortschritt, Gefahr. Blau = in Arbeit, Diagramm. Gelb = Hauptaktion „hinzufügen“, Bewertung, Hervorhebung. Grün = erledigt, verbunden. Farbe nie nur zur Dekoration.
8. **Gerätesache bleibt auf dem Gerät.** Darstellungseinstellungen (Hintergrund, Seitenbreite, Cover-Stil) liegen in `localStorage` und wirken sofort ohne Server. Inhaltliche Einstellungen liegen am Server.
9. **Rückgängig statt Rückfrage.** Wo es geht, wird eine Aktion sofort ausgeführt und ein Toast mit „Rückgängig“ angeboten, statt vorher zu fragen.

---

## 3. Design-Tokens

### 3.1 Vollständiger Token-Block (wörtlich übernehmen)

Diese beiden Blöcke sind das Herz der Sprache. Für ein neues Projekt **wörtlich kopieren**, auch Tokens, die du zunächst nicht brauchst.

```css
:root {
  color-scheme: light;

  --paper:         #F5F2EC;   /* Seitenfläche, warmes Papier */
  --paper-2:       #EFEBE3;   /* leicht abgesetzte Fläche in Papier (Spuren, Fortschrittsgrund) */
  --surface:       #EAE5DC;   /* Panels, Felder, Seitenleiste */
  --surface-2:     #DFD9CD;   /* gedrückter/aktiver Zustand auf Surface */
  --ink:           #111111;   /* Text, Linien mit Gewicht, Primärknopf */
  --ink-2:         #2B2926;   /* Fließtext, zweite Ebene */
  --muted:         #54504A;   /* Metaangaben, Platzhalter */
  --ink-muted:     var(--muted);

  --red:           #C42222;
  --blue:          #144DB3;
  --yellow:        #F2B705;
  --yellow-deep:   #7A5400;   /* Gelb als Textfarbe (Sterne) mit AA-Kontrast */
  --green:         #196A3B;

  --line:          rgba(17, 17, 17, 0.14);   /* Standard-Haarlinie */
  --line-strong:   rgba(17, 17, 17, 0.46);   /* Rahmen von Feldern, Knöpfen, Covern */
  --border:        var(--line);

  --glass-bg:        rgba(245, 242, 236, 0.80);
  --glass-bg-strong: rgba(245, 242, 236, 0.86);
  --glass-border:    rgba(17, 17, 17, 0.14);
  --glass-highlight: rgba(255, 255, 255, 0.78);
  --glass-shadow:    0 10px 30px rgba(17, 17, 17, 0.14), 0 2px 8px rgba(17, 17, 17, 0.08);

  --font-display:  "Big Shoulders Display", "Arial Narrow", sans-serif;
  --font-serif:    "Instrument Serif", Georgia, serif;
  --font-sans:     "Instrument Sans", system-ui, -apple-system, sans-serif;
  --font-mono:     ui-monospace, "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace;

  --wrap-max:      1360px;
  --wrap-pad:      clamp(16px, 3.5vw, 44px);
  --sidebar-w:     272px;
  --cover-scale:   1;          /* Skalierung aller Cover-Maße: Klein 0.72, Mittel 1, Groß 1.3 (html[data-cover-size]) */
  --radius-sm:     2px;
  --radius-md:     4px;
  --ease-out:      cubic-bezier(0.22, 1, 0.36, 1);
}

html.is-night {
  color-scheme: dark;

  --paper:         #101113;   /* mattes Graphit */
  --paper-2:       #15171B;
  --surface:       #181A1F;
  --surface-2:     #22252C;
  --ink:           #F2EFE9;
  --ink-2:         #D5D0C6;
  --muted:         #A39E94;
  --ink-muted:     var(--muted);

  --red:           #F25C5C;
  --blue:          #6CA0FF;
  --yellow:        #F5C431;
  --yellow-deep:   #F5C431;
  --green:         #4CD484;

  --line:          rgba(242, 239, 233, 0.14);
  --line-strong:   rgba(242, 239, 233, 0.38);
  --border:        var(--line);

  --glass-bg:        rgba(24, 26, 31, 0.80);
  --glass-bg-strong: rgba(20, 22, 27, 0.86);
  --glass-border:    rgba(242, 239, 233, 0.16);
  --glass-highlight: rgba(255, 255, 255, 0.12);
  --glass-shadow:    0 12px 32px rgba(0, 0, 0, 0.52), 0 2px 10px rgba(0, 0, 0, 0.34);
}
```

### 3.2 Bedeutung der Farben (verbindlich)

| Token | Rolle | Typische Stellen | NIE für |
| --- | --- | --- | --- |
| `--paper` | Grundfläche jeder Seite, Hintergrund von Dialogen, Kopf- und Fußzeile | `body`, `.modal-dialog`, `.site-header` | Panels (die sind `--surface`) |
| `--surface` | Fläche, die sich vom Papier abhebt | `.panel`, `.input`, `.app-sidebar`, `.state-box` | Seitengrund |
| `--surface-2` | gedrückt, ausgewählt, Hover auf Surface | `.mode-switch [aria-pressed=true]`, Stern-Hover | große Flächen |
| `--ink` | Text, starke Linie, Primärknopf, aktiver Segmentknopf | `.btn--primary`, `.seg-group [aria-pressed=true]`, aktiver Buchtab | Fließtext langer Absätze (dafür `--ink-2`) |
| `--ink-2` | Fließtext, Beschreibung, sekundäre Labels | `.body-copy`, `.manage-row-hint` | Überschriften |
| `--muted` | Metaangaben, Platzhalter, inaktive Tabs | `.meta-label`, `.hint`, `.nav-tab` inaktiv | Fehlermeldungen |
| `--red` | Fokusring, aktiver Navigationsstrich, Lesefortschritt, Auswahl, Gefahr | `:focus-visible`, `.nav-tab[aria-current]`, `.cover-progress-fill`, `.btn--danger` | Dekoration, Erfolgsmeldungen |
| `--blue` | „in Arbeit“, Diagrammbalken, Infohinweise | `.badge--reading`, `.chart-bar`, `.alert-box--info` | Links im Fließtext |
| `--yellow` | Hauptaktion „hinzufügen“, Sterne, Markierung, Tour-Spot | `.btn--accent`, `mark`, `.tour-spot`, aktiver Moduswechsel (Unterstrich) | Text auf Papier (zu wenig Kontrast, dafür `--yellow-deep`) |
| `--green` | gelesen, erledigt, verbunden | `.badge--read`, `.toast--ok`, Heatmap | Knöpfe |

**Kontrast:** Alle Text-/Hintergrund-Paare der Tokens sind in Tag und Nacht auf WCAG AA geprüft (Fließtext mindestens 4,5:1, große Schrift 3:1). Neue Farbkombinationen MUSST du nachrechnen. Text auf `--red`, `--blue`, `--green` ist im Tagmodus `#FFFFFF`, im Nachtmodus `#101113` (weil die Nachtfarben hell sind).

**Feste Bauhaus-Werte:** Einige Stellen benutzen die Tagwerte unabhängig vom Modus als *Farbfläche* (`#C42222`, `#144DB3`, `#F2B705`, `#111111`), z. B. farbige Widget-Kacheln (`.dash-w--red`), gestapelte Buchrücken und das Anführungszeichen im Zitat-Widget. Das ist gewollt: eine Farbfläche bleibt in beiden Modi dieselbe Farbfläche. Text darauf MUSS 4,5:1 erreichen.

### 3.3 Dritter Modus: „Bunt“

`html.is-bunt` legt sich über Tag *oder* Nacht. Er überschreibt die Primärfarben leicht (`--red: #B21B1B` usw.) und erzeugt mit `color-mix()` getönte Varianten:

```css
--bunt-surface-blue / -red / -yellow   /* Surface mit 7 bis 10 % Primärfarbe */
--bunt-paper-blue / -red / -yellow     /* Papier mit 5 bis 7 % Primärfarbe */
--bunt-border-blue / -red / -yellow    /* line-strong mit Primärfarbe gemischt */
```

Typische Bunt-Regeln: Kopfzeile bekommt unten einen dreigeteilten Rot-Blau-Gelb-Strich (`border-image: linear-gradient(90deg, red 0 33.33%, blue 33.33% 66.66%, yellow 66.66% 100%) 1`), `.section-title` wird blau mit rotem 5-px-Balken links, `.panel` bekommt einen 3-px-Blau-Strich oben, Dialoge einen 4-px-Rot-Strich oben. Bunt ist **eine Option für Liebhaber**, nicht der Standard. Neue Komponenten MÜSSEN in Tag und Nacht gut aussehen; in Bunt SOLLEN sie zumindest nicht kaputt sein.

### 3.4 Dreifarbiger Strich als Signatur

Der Strich `rot | gelb | blau` (je ein Drittel) ist das wiedererkennbare Ornament der Sprache. Er erscheint nur an **besonderen Rahmen**: oben am Einrichtungsassistenten (`.onb-panel::before`, 10 px hoch), im Bunt-Modus an Kopf- und Fußzeile. Nicht an gewöhnlichen Panels.

---

## 4. Typografie

### 4.1 Schriften

Drei selbst gehostete WOFF2-Dateien, **keine** externen Schriftquellen (DSGVO, offline im Heimnetz).

```css
@font-face { font-family: "Big Shoulders Display"; font-weight: 800 900; font-display: swap;
  src: url("/kit/fonts/big-shoulders-display-latin.woff2") format("woff2"); }
@font-face { font-family: "Instrument Sans"; font-weight: 400 700; font-display: swap;
  src: url("/kit/fonts/instrument-sans-latin.woff2") format("woff2"); }
@font-face { font-family: "Instrument Sans"; font-style: italic; font-weight: 400; font-display: swap;
  src: url("/kit/fonts/instrument-sans-italic-latin.woff2") format("woff2"); }
@font-face { font-family: "Instrument Serif"; font-weight: 400; font-display: swap;
  src: url("/kit/fonts/instrument-serif-latin.woff2") format("woff2"); }
```

| Schrift | Gewicht | Wofür | Nie für |
| --- | --- | --- | --- |
| **Big Shoulders Display** | 900 (800) | Seitentitel, Regal-/Abschnittstitel, Dialogtitel, Wortmarke, große Zahlen (KPI, Widget-Zahlen, Bewertung) | Fließtext, Knöpfe, Labels |
| **Instrument Serif** | 400 | Werktitel auf der Detailseite, Zitate, Platzhalter-Cover, Lesetext im Reader | UI-Bedienelemente |
| **Instrument Sans** | 400 bis 700 | alles andere: Knöpfe, Labels, Formulare, Tabellen, Fließtext | große Überschriften |

### 4.2 Typo-Rollen (Klassen)

| Klasse | Schrift | Größe | Gewicht | Groß? | Einsatz |
| --- | --- | --- | --- | --- | --- |
| `.section-title` | Display | `clamp(2rem, 4vw, 3.25rem)`, Zeilenhöhe 1,04 | 900 | **ja** | genau einmal pro Seite als `<h1>` |
| `.shelf-title` | Display | `clamp(1.5rem, 2.4vw, 2rem)` | 900 | **ja** | Abschnitte einer Seite (`<h2>`): Regal, Diagramm, Bereich in Entdecken |
| `.modal-title` | Display | 1,75rem (Handy 1,4375rem) | 900 | **ja** | Titel eines Dialogs |
| `.serif-heading` | Serif | `clamp(1.75rem, 3.2vw, 2.75rem)` | 400 | nein | redaktionelle Überschrift |
| `.detail-title` | Serif | Handy 1,5rem, Desktop `clamp(2rem, 4vw, 3.125rem)` | 400 | nein | Titel des Objekts auf seiner Detailseite |
| `.panel-title` | Sans | 1,0625rem | 700 | **nein** | Überschrift innerhalb eines Panels oder einer Einstellungsseite |
| `.body-copy` | Sans | 0,9375rem, Zeilenhöhe 1,62, max. 68ch | 400 | nein | Beschreibungen, ganze Sätze |
| `.hint` | Sans | 0,875rem, max. 60ch, `--muted` | 400 | nein | erklärender Satz unter einem Titel oder Feld |
| `.meta-label` | Sans | 0,8125rem, `--muted`, `tabular-nums` | 600 | nein | kurze Angaben: „27 Bücher“, „Version 0.3.29“, Datum |
| `.field label`, `.field-legend` | Sans | 0,8125rem, `--muted` | 700 | nein | Feldbeschriftung |
| `.btn` | Sans | 0,8125rem | 700 | nein | Knopftext |
| `.kpi-value`, `.dash-w-big` | Display | bis 3 bzw. 4,5rem, `tabular-nums` | 900 | – | große Zahl |

### 4.3 Regeln

- **Großbuchstaben nur** für `.section-title`, `.shelf-title`, `.modal-title`, Onboarding-/Tour-Titel und die Wortmarke. Knöpfe, Etiketten, Hinweise, Tabs: **normale Schreibweise, keine Sperrung** (`letter-spacing` 0 bis 0,02em). Ganze Sätze in Großbuchstaben sind ein Fehler.
- **Alle Schriftgrößen in `rem`**, kleinste erlaubte Größe `0.6875rem` (11 px). So wächst alles mit der Schriftgröße des Browsers bzw. von iOS (`html { font: -apple-system-body; }` unter `@supports (-webkit-touch-callout: none)`).
- **Höhen von Elementen mit Text als `min-height`**, nie als feste `height`, damit die App bei doppelter Schriftgröße bedienbar bleibt. Ausnahme: `.btn` und `.input` haben `height: 44px` *und* `min-height: 44px`; bei Zeilenumbruch wird `height: auto` gesetzt.
- **Zahlen in Tabellen, Zählern, KPIs** immer mit `font-variant-numeric: tabular-nums`.
- **Lange Wörter:** Titel bekommen `overflow-wrap: anywhere`, Fließtext `hyphens: auto` nur bei Platzhalter-Covern. Namen werden nie mitten im Wort getrennt (`hyphens: manual` beim Autor).
- **Zeilen kürzen** mit `-webkit-line-clamp` (Kartentitel 2 Zeilen, Platzhaltertitel 4), nie mit abgeschnittenem Text ohne Auslassungspunkte.

---

## 5. Raster, Abstände, Breiten, Breakpoints

### 5.1 Seitenbreite

```css
.wrap { max-width: var(--wrap-max); width: 100%; margin-inline: auto; padding-inline: var(--wrap-pad); }
.main-shell { flex: 1 0 auto; padding-block: clamp(24px, 3vw, 40px) 64px; }
```

`--wrap-max` ist eine Nutzereinstellung: `schmal` 960 px, `standard` 1360 px, `breit` 1600 px, `voll` ohne Grenze (`html[data-page-width]`). `--wrap-pad` wächst fließend von 16 px (Handy) bis 44 px (Desktop).

### 5.2 Abstandsskala

Es gibt keine benannten Abstands-Tokens, aber eine feste Skala. Verwende **nur** diese Werte:

`2 · 4 · 6 · 8 · 10 · 12 · 14 · 16 · 18 · 20 · 24 · 28 · 36 · 44` (px)

| Abstand | Typischer Einsatz |
| --- | --- |
| 4 bis 6 | innerhalb einer Gruppe (Label zu Feld, Badges untereinander) |
| 8 bis 10 | zwischen Knöpfen einer Reihe, zwischen Chips |
| 12 bis 14 | zwischen Karten im Raster (Widgets 14, Handy 10), Panel-Kopf zu Inhalt |
| 16 bis 20 | Innenabstand von Panels (20, Handy 16), zwischen Panels (20) |
| 24 bis 28 | Seitenkopf zu Inhalt (24), Werkzeugleiste zu Inhalt (28) |
| 36 | zwischen Regalen / großen Abschnitten |

Raster mit Karten nutzen immer `repeat(auto-fill | auto-fit, minmax(min(100%, Xpx), 1fr))`, damit bei 320 px nichts überläuft.

**Keine `style`-Attribute für feste Werte.** Kleine Korrekturen laufen über die Hilfsklassen in `web/css/utilities.css` (`.u-mt-s1` bis `.u-mt-s4`, `.u-mb-s4`, `.u-gap-s2`, `.u-flex`, `.u-w-full` …), alles Größere bekommt eine eigene Klasse. Berechnete Werte stehen in `data-vars` (`data-vars="--value:${pct}%"`), `render()` macht daraus CSS-Variablen.

### 5.3 Breakpoints

Die App kennt **drei Zustände**: Handy, Tablet, Desktop. Die harte Grenze zwischen „Handy-Navigation“ und „Desktop-Navigation“ ist **960 / 961 px**.

| Grenze | Was passiert |
| --- | --- |
| `max-width: 1260px` | Werkzeugleiste umbrechen |
| `max-width: 1200px` | Kopfnavigation enger, Wortmarke kleiner |
| `max-width: 1080px` | Knopftexte in der Kopfzeile verschwinden, nur Symbole |
| **`max-width: 960px`** | **Handy-Modus:** Kopf-Tabs und Seitenleiste weg, untere Leiste mit fünf Zielen erscheint, Glas-Oberflächen an, Filter als Blatt von unten, Einstellungen als Liste *oder* Unterseite |
| `min-width: 961px` | Detailseite zweispaltig (Cover sticky links), Einstellungen zweispaltig (Liste links sticky) |
| `max-width: 760px` | Werkzeugleiste einspaltig, Segmentgruppen volle Breite |
| `max-width: 699px` / `1099px` | Widget-Raster 2 / 6 / 12 Spalten |
| `max-width: 640px` / `600px` | Dialoge als Blatt von unten mit Griff, Onboarding vollflächig |
| `max-width: 960px and max-height: 479px` | Querformat: untere Leiste ohne Symbole, nur Text |
| `@container (max-width: 96px)` | sehr kleine Cover zeigen nur den Titel |

Zusätzlich: `(display-mode: standalone)` (als PWA installiert) bekommt dieselben Glas-Oberflächen wie das Handy.

Hilfsklassen: `.only-mobile` (nur bis 960 px sichtbar), `.only-desktop` (nur ab 961 px).

---

## 6. Formen, Linien, Flächen, Glas

- **Radien:** `--radius-sm: 2px` für Cover, Badges, Chips, Karten, Widgets. `--radius-md: 4px` für Knöpfe, Felder, Panels, Dialoge. **Keine** Pillenform für Knöpfe. `999px` nur für Fortschrittsbalken, Zähler-Badges und Glasflächen. Auch Umschalter (`.seg-group`, `.mode-switch`) und Chips bleiben am Handy kantig.
- **Linien statt Schatten.** Trennung erfolgt über `1px solid var(--line)`. Rahmen um bedienbare Dinge: `1px solid var(--line-strong)`. Betonte Trennung (z. B. vor dem Gefahrenbereich): `2px solid var(--line-strong)`. Akzentstriche: 3 px oben an KPI-Karten (`border-top: 3px solid var(--red | --blue | --yellow | --ink)`), 3 bis 5 px links an Hinweisen und Platzhalter-Covern.
- **Schatten:** Auf dem Desktop praktisch keine. Einzige Ausnahme im Inhalt: Cover haben einen kaum sichtbaren Schatten (`0 1px 2px var(--cover-shadow)`), optional „Stark“ in den Cover-Einstellungen. Sonst erlaubt: `--glass-shadow` auf Glasflächen (Handy), der Tour-Spot (`box-shadow: 0 0 0 9999px rgba(16,17,19,.66)`), das Filter-Blatt (`0 -8px 24px rgba(0,0,0,.12)`).
- **Abdunklung hinter Dialogen:** `rgba(16, 17, 19, 0.72)` (Glas-Modus 0,56; ohne Transparenz 0,78).
- **Cover:** immer Seitenverhältnis `2 / 3`, `1px solid var(--line-strong)`, Radius 2 px, Hintergrund `--surface`.

### 6.1 Glas (nur Handy und PWA)

Bei `max-width: 960px` oder `display-mode: standalone` bekommen **nur schwebende Bedienflächen** einen Glaseffekt: Kopfzeile, untere Leiste, Mehrfachauswahl-Leiste, Toasts, Dialoge.

```css
background: var(--glass-bg);
backdrop-filter: blur(18px) saturate(160%);
-webkit-backdrop-filter: blur(18px) saturate(160%);
border: 1px solid var(--glass-border);
box-shadow: inset 0 1px 0 var(--glass-highlight), var(--glass-shadow);
```

Regeln: höchstens zwei bis drei Glasflächen gleichzeitig; Deckkraft 0,72 bis 0,86, damit Text AA bleibt; **nie** Glas im Inhalt (Panels, Karten). Untere Leiste als schwebende Kapsel (`border-radius: 28px`, 10 px Abstand zum Rand, max. 560 px breit), aktive Zelle `border-radius: 22px`. Fallbacks: `@supports (backdrop-filter: …)`, `prefers-reduced-transparency: reduce` setzt alle Glas-Tokens auf `--paper` und schaltet `backdrop-filter` ab. Auf dem Desktop bleibt alles massiv.

### 6.2 Hintergrund

Der Seitengrund ist ein `position: fixed`-Pseudo-Element auf `body::before` (kein `background-attachment: fixed`, das ist mobil teuer). Stile: Verläufe (`schlicht`, `sanft` = Standard, `warm`, `kuehl`, `bauhaus`, `aurora`, `sonnenuntergang`), SVG-Muster und Szenen (deterministisch erzeugt in `web/kit/js/bg-patterns.js`). Der Farbanteil ist über `--bg-int` (Stärke 0 bis 100, Standard 40) begrenzt auf **höchstens 8 %**, damit alle Textkontraste AA bleiben.

---

## 7. Bewegung

| Element | Bewegung | Dauer / Kurve | Bedingung |
| --- | --- | --- | --- |
| Knopf Hover | `translateY(-1px)` | 0,12 s `--ease-out` | `(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)` |
| Knopf Druck | `translateY(1px) scale(0.985)` | 0,12 s | immer |
| Cover Hover | Rahmen `translateY(-2px)`, Bild `scale(1.025)`, Rahmen wird `--ink` | 0,18 s / 0,45 s | wie Knopf Hover |
| Logo Hover | rotes Dreieck fällt 14 px | 0,28 s | `(hover: hover) and (prefers-reduced-motion: no-preference)` |
| Logo-Einstieg (groß) | Teile bauen sich nacheinander auf | 0,45 bis 0,5 s, versetzt | nur `.brand-mark--animated`, aus bei reduzierter Bewegung |
| Farben (Hover, Aktiv) | `background-color`, `color`, `border-color` | 0,15 s ease | immer |
| Untere Leiste Druck | `scale(0.96)` | 0,12 s | immer |

**Regeln:** Jede Bewegung bestätigt eine Bedienung. Keine Bewegung ohne Nutzeraktion (Ausnahme: einmaliger Logo-Aufbau auf großen Einstiegsseiten). Alles Räumliche ist hinter `prefers-reduced-motion: no-preference`. Keine Parallaxe, kein Scroll-Einblenden, keine Endlosanimation, keine Animation von Layout-Eigenschaften (Breite, Höhe, Position) außer bei Einklapp-Pfeilen (`transform: rotate`).

---

## 8. App-Shell und Ebenen

### 8.1 Gerüst

```html
<body>
  <a class="skip-link" href="#main">Zum Inhalt springen</a>

  <header class="site-header">              <!-- sticky, z 90 -->
    <div class="wrap nav-inner">
      <a class="logo">Marke + WORTMARKE</a>
      <nav class="nav-tabs">…Hauptziele…</nav>   <!-- nur Desktop -->
      <div class="nav-actions">
        <button class="btn btn--accent btn--sm">+ Buch</button>   <!-- die eine Hauptaktion -->
        <button id="btn-header-search" class="btn btn--outline btn--sm btn-icon-only">Lupe</button>  <!-- fokussiert die Suche, Handy: #/suche -->
        <div class="user-menu-slot"></div>     <!-- .user-pill: .user-avatar (Initiale, blaues Quadrat 28 px) + Name, ohne Rahmen -->
        <button id="btn-sidebar-toggle" class="btn btn--outline btn--sm btn-icon-only">Panel-Symbol</button>  <!-- Rechteck mit Trennlinie links -->
      </div>
    </div>
  </header>

  <div class="offline-banner" hidden>…</div>
  <div class="session-banner" role="alert" hidden>…</div>

  <div class="app-body">
    <aside class="app-sidebar" hidden></aside>         <!-- nur Desktop -->
    <div class="reading-timer-strip" hidden></div>     <!-- laufender Vorgang, volle Breite -->
    <main id="main" class="main-shell" tabindex="-1">
      <div id="view-root" class="wrap">…Ansicht…</div>
    </main>
  </div>

  <footer class="site-footer">…</footer>

  <nav class="mobile-bottom-nav" hidden>…5 Ziele…</nav>  <!-- nur Handy -->
  <div class="drop-overlay" hidden>…</div>               <!-- Datei-Ablage per Ziehen -->
  <div class="modal-backdrop" hidden>                     <!-- ein einziger Dialog-Host -->
    <div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-head"><h2 class="modal-title"></h2><button class="icon-btn">✕</button></div>
      <div class="modal-body"></div>
    </div>
  </div>
  <div class="toast-stack" role="status" aria-live="polite"></div>
</body>
```

Merke: Es gibt **genau einen** Dialog-Host und **genau einen** Toast-Stapel. Ansichten werden in `#view-root` gerendert; bei jedem Adresswechsel wird `#view-root` durch einen frischen Knoten ersetzt, damit späte Antworten einer verlassenen Ansicht nichts überschreiben.

### 8.2 Ebenen (z-index)

| z-index | Ebene |
| --- | --- |
| 1 bis 4 | innerhalb von Karten (Klickfläche über Karte, Auswahlhaken) |
| 20 | sticky Tab-Leiste auf der Detailseite |
| 60 | Seitenleiste (Desktop, fixed) |
| 80 | Mehrfachauswahl-Leiste (sticky unten) |
| 90 | Kopfzeile (sticky) |
| 100 | untere Leiste (Handy) |
| 124 / 125 | Abdunklung / Filter-Blatt (Handy) |
| 130 | Trefferliste der globalen Suche |
| 200 | Dialog |
| 250 | Ablage-Overlay |
| 300 | Toasts, Sprunglink, Einrichtungsassistent |
| 310 | Funktions-Tour |

Neue Ebenen MÜSSEN in diese Tabelle passen. Keine Werte wie `9999`.

---

## 9. Navigation und Informationsarchitektur

### 9.1 Ebenen der Navigation

1. **Hauptziele** (Desktop: Kopf-Tabs, Handy: untere Leiste). Wenige, feste Ziele.
2. **Seitenleiste** (nur Desktop, ein-/ausblendbar, links oder rechts): Darstellung, globale Suche, Ansicht (nur auf „Bücher“), Aktionen, Konto. Bis 1200 px startet sie zugeklappt. Auf dem Handy gibt es **keine** Seitenleiste; ihre Inhalte liegen auf den Seiten „Suche“ und „Mehr“ und im Filter-Blatt.
3. **Bereiche innerhalb einer Seite** (Tabs, siehe Abschnitt 11, oder einklappbare Abschnitte).
4. **Dialoge** für abgeschlossene Aufgaben (Hinzufügen, Bearbeiten, Teilen), nie für Navigation.

### 9.2 Hauptziele

| Desktop (Kopf-Tabs) | Handy (untere Leiste, **fünf feste Ziele**) |
| --- | --- |
| Übersicht · Bücher · Entdecken · Zitate · Tagebuch · Lesekreis (nur mit Konto) · Statistik | Übersicht · Bücher · Suche · Entdecken · Mehr |

- Auf dem Handy sind es **immer genau fünf** Ziele. Keine wechselnden Ziele, kein sechstes, kein Menü daneben.
- „Mehr“ ist eine ruhige Zeilenliste (siehe 12.8), nicht ein Menü-Overlay.
- „Suche“ ist auf dem Handy ein eigenes Ziel, weil die globale Suche am Desktop in der Seitenleiste wohnt.
- Ein Abzeichen auf „Mehr“ ist nur ein **Punkt** (kein Zähler), wenn dort etwas offen ist. Zähler stehen in den Zeilen der Mehr-Seite.
- Aktiver Zustand: Desktop `color: var(--ink)` + 2 px roter Unterstrich; Handy Symbol rot, roter 2,5-px-Balken oben, im Glas-Modus zusätzlich getönte Kapsel.

### 9.3 Adressen (Hash-Router)

Alle App-Adressen sind Hash-Adressen (`#/…`). Jede Ansicht ist per Adresse direkt erreichbar und überlebt Neuladen.

| Adresse | Ansicht |
| --- | --- |
| `#/` | Bücher (Hauptliste) |
| `#/dashboard` | Übersicht (Widgets) |
| `#/book/{id}?teil=lesen` | Detailseite, Teil im Query |
| `#/read/{buch}/{datei}?ch=3` | Reader (Vollbild-Modus) |
| `#/discover`, `#/booklist/{liste}/{index}` | Entdecken, Unterseite eines Listeneintrags |
| `#/quotes`, `#/tagebuch`, `#/stats`, `#/circle`, `#/circle/reads/{id}` | weitere Hauptziele |
| `#/suche?q=…`, `#/mehr` | Handy-Ziele |
| `#/settings`, `#/settings/{seite}?sec={abschnitt}` | Einstellungen |

**Regeln für Adressen:**
- Zustand, den man teilen oder zu dem man zurückkehren will (gewählter Tab, Suchbegriff), gehört in die Adresse (`?teil=`, `?q=`, `?sec=`).
- Tabwechsel ändert die Adresse mit `history.replaceState` (kein neuer Verlaufseintrag).
- Veraltete Adressen leiten weiter (`location.replace`) statt ins Leere zu laufen, ggf. mit Toast („Der Feeds-Bereich wurde entfernt …“).
- Unbekannte oder nicht erlaubte Unterseiten leiten auf die nächsthöhere Ebene (`#/settings`).
- Scheitert eine Ansicht, steht der Grund **auf der Seite** (`.alert-box` mit „Neu laden“), nie nur in der Konsole.

### 9.4 Zurück

- Detail- und Unterseiten beginnen mit einem Zurück-Link `.detail-back`: `<span aria-hidden="true">←</span> Ziel`. Der Text nennt das Ziel („Bücher“, „Einstellungen“), nicht „Zurück“.
- Das Zurück-Ziel wird gemerkt (`nav-memory.js`): wer aus der Übersicht kommt, kommt zur Übersicht zurück.
- Auf dem Desktop entfällt der Zurück-Link, wo die Liste daneben sichtbar ist (Einstellungen).

### 9.5 Tastenbefehle (nur feine Zeiger)

Muster „g + Buchstabe“ für Ziele, Einzeltasten für Aktionen, `?` für die Übersicht. Beispiel: `g u` Übersicht, `g b` Bücher, `g e` Entdecken, `g z` Zitate, `g s` Statistik, `/` Suche, `n` Buch hinzufügen, `m` Seitenleiste, `t` Tag/Nacht, `?` Liste aller Befehle. Die Liste ist **Daten** (`SHORTCUTS` in `shortcuts.js`) und wird in Hilfe und Dialog aus derselben Quelle gerendert. Die Hilfe-Seite zeigt den Block nur bei `(hover: hover) and (pointer: fine)`.

---

## 10. Hierarchie innerhalb einer Seite

Jede Ansicht folgt derselben Reihenfolge von oben nach unten. Lass Stufen weg, die du nicht brauchst, aber **ändere nie die Reihenfolge**.

```
1  Zurück-Link             .detail-back            (nur Unter-/Detailseiten)
2  Seitenkopf              .page-head
     ├ Kurzangabe           .meta-label             ("27 Bücher", Datum) – optional, nie Wiederholung des Titels
     ├ Seitentitel          h1.section-title        (genau einmal)
     └ Kopf-Aktionen        .page-head-meta         (höchstens 1 gefüllter Knopf + 1 bis 2 Outline)
3  Dringende Hinweise      .panel mit Farbstrich links / .alert-box   (nur wenn etwas zu tun ist)
4  Werkzeugleiste          .toolbar                 (Suche, Filter, Ansicht)
5  Inhalt                  Regale / Raster / Liste / Widgets / Teile
6  Seltene Eingaben        <details> eingeklappt     ("Zitat hinzufügen", "Aus Kindle importieren")
7  Gefahrenbereich         .manage-danger            (Löschen, ganz unten, mit 2-px-Linie abgesetzt)
```

### 10.1 Seitenkopf

```html
<div class="page-head">
  <div class="page-head-titles">
    <p class="meta-label">27 Bücher</p>
    <h1 class="section-title">BÜCHER</h1>
  </div>
  <div class="page-head-meta">
    <button class="btn btn--outline btn--sm">Anpassen</button>
  </div>
</div>
```

`.page-head`: Flex, umbrechend, `align-items: flex-end`, `padding-bottom: 20px`, **Haarlinie unten**, `margin-bottom: 24px`. Der Titel steht im HTML als Großbuchstaben (`BÜCHER`) oder bekommt sie per CSS; beides ist erlaubt, aber pro Projekt einheitlich.

### 10.2 Abschnitte

Ein Abschnitt hat einen Kopf `.shelf-header` (Titel links `h2.shelf-title`, Metaangabe und Abschnittsaktionen rechts, Haarlinie unten, 14 px Abstand zum Inhalt). Abstand zwischen Abschnitten 36 px. Innerhalb eines Panels heißt der Kopf `.panel-head` und der Titel `h2.panel-title` (keine Display-Schrift).

### 10.3 Überschriftenebenen

| Ebene | Element | Klasse |
| --- | --- | --- |
| Seite | `h1` (genau einer) | `.section-title` (oder `.detail-title` auf Detailseiten) |
| Abschnitt der Seite | `h2` | `.shelf-title` |
| Panel / Einstellungsblock | `h2` bzw. `h3` | `.panel-title` |
| Untergruppe im Panel | `p` oder `h3` | `.panel-title` kleiner oder `.meta-label` |

### 10.4 Gewichtung von Aktionen

| Stufe | Klasse | Wann | Pro Ansicht |
| --- | --- | --- | --- |
| Hauptaktion „Neu“ | `.btn--accent` (gelb) | Etwas hinzufügen (global in der Kopfzeile) | 1 |
| Hauptaktion der Ansicht | `.btn--primary` (Tinte) | „Weiterlesen“, „Speichern“, „Übernehmen“ | 1 |
| Nebenaktion | `.btn--outline` | alles andere | beliebig, aber gruppiert |
| Gefahr | `.btn--danger` | Löschen, Entfernen | 1, am Ende |
| Textaktion | unterstrichener Link `.dash-inline-link` | „Alle ansehen“, „Anpassen“ am Seitenende (Handy) | beliebig |

---

## 11. Tabs: vier Arten, klare Regeln

Es gibt **vier** Tab-Arten. Verwechsle sie nicht. Jede hat ihren eigenen Zweck und ihr eigenes Aussehen.

### 11.1 Navigations-Tabs (Hauptziele)

- **Zweck:** Wechsel zwischen Hauptzielen der App. Jeder Tab ist eine eigene Adresse.
- **Element:** `<a class="nav-tab" href="#/…" data-tab="…">`, aktiv mit `aria-current="page"`.
- **Aussehen:** Sans 0,875rem fett, `--muted`; aktiv `--ink` mit **2 px rotem Unterstrich**. Keine Rahmen, kein Hintergrund. Mindesthöhe 44 px.
- **Handy:** werden zur unteren Leiste (`.mbn-item`: Symbol 20 px + Text 0,6875rem fett darunter).

### 11.2 Inhalts-Tabs (Teile einer Detailseite)

- **Zweck:** ein großes Objekt in **drei bis fünf** Teile zerlegen, damit der erste Blick kurz bleibt. Beispiel Buchseite: **Überblick · Lesen · Zitate · Verwaltung**.
- **Element:** `role="tablist"` mit `button.book-tab[role="tab"][aria-selected][aria-controls]`; Panels `div.book-part[role="tabpanel"][aria-labelledby]`, inaktive mit `hidden`.
- **Aussehen:** Unterstrich-Tabs. Sans 0,8125rem (Desktop 0,9375rem) fett, inaktiv `--ink-2`, aktiv `--ink` mit **3 px Tinten-Unterstrich**; Grundlinie `1px solid var(--line-strong)`. Handy: Tabs teilen die Breite (`grid-auto-flow: column; grid-auto-columns: minmax(max-content, 1fr)`), seitlich scrollbar ohne sichtbare Leiste. Desktop: linksbündig mit 1,5rem Abstand.
- **Verhalten:**
  - Tab-Leiste ist **sticky** unter der Kopfzeile (`top: var(--site-header-h)`, Hintergrund `--paper`).
  - Gewählter Teil steht in der Adresse (`?teil=`), Wechsel per `history.replaceState`.
  - Pfeiltasten links/rechts wechseln den Tab (`wireTablistKeys`), nur der aktive Tab hat `tabindex="0"`.
  - Teile laden **beim ersten Öffnen** nach, was teuer ist (z. B. Sync-Diagnose).
- **Ordnung der Teile:** vom Häufigsten zum Seltensten. Der letzte Teil heißt „Verwaltung“ und enthält alles Administrative inklusive Gefahrenbereich.
- **Inneres eines Teils:** keine Karten. Blöcke (`.book-block`) sind durch Haarlinie oben getrennt, `padding: 1rem 0`. Selteneres liegt in `<details class="book-fold">` mit Chevron rechts.

### 11.3 Dialog-Tabs

- **Zweck:** verschiedene *Wege zum selben Ziel* in einem Dialog. Beispiel „Buch hinzufügen“: Suche · Upload · Scan · Manuell; „Cover ändern“: Web-Suche · Bild hochladen · Bild-URL.
- **Element:** `.modal-tabs[role="tablist"]` mit `button.modal-tab[role="tab"][aria-selected]`.
- **Aussehen:** kleine **Kästchen-Tabs**: Rahmen `--line-strong`, Radius 2 px, 44 px hoch; aktiv **gefüllt** (`--ink` Hintergrund, `--paper` Text). Darunter Haarlinie mit 12 px Abstand.
- Wechsel ändert nicht die Adresse.

### 11.4 Segment-Tabs (Ansichten und Filter)

- **Zweck:** Ansicht oder Filter derselben Liste umschalten. Beispiele: Regale | Normal, Alle | Liest | Ungelesen | Gelesen | Abgebrochen, Feed | Lesekreis | Gemeinsam lesen | Anfragen.
- **Element:** `.seg-group[role="group"]` mit `button[aria-pressed]`. Wenn das Segment ganze Inhaltsbereiche wechselt, `role="tablist"` / `role="tab"` und zusätzlich `aria-selected`.
- **Aussehen:** verbundene Knöpfe in einem Rahmen (`--line-strong`, Radius 4 px), Trennlinien zwischen den Knöpfen; aktiv **gefüllt mit Tinte**. Unter 760 px volle Breite, Knöpfe teilen sich den Platz und umbrechen.
- **Sonderform Modus-Umschalter** (`.mode-switch`: Tag | Nacht | Bunt): aktiv ist **nicht** gefüllt, sondern `--surface-2` mit 2 px **gelbem** Unterstrich innen. Damit unterscheidet sich „Einstellung“ optisch von „Filter“.

### 11.5 Entscheidungshilfe

| Frage | Tab-Art |
| --- | --- |
| Wechsle ich zu einem anderen Ort der App? | Navigations-Tab |
| Zeige ich einen anderen Teil desselben Objekts? | Inhalts-Tab |
| Wähle ich einen anderen Weg in einem Dialog? | Dialog-Tab |
| Filtere oder ordne ich dieselbe Liste anders? | Segment |
| Mehr als fünf Bereiche oder sehr ungleich wichtig? | **Keine Tabs**, sondern einklappbare Abschnitte (`<details>`) oder eine Zeilenliste mit Unterseiten |

---

## 12. Übersichten und Seitentypen

### 12.1 Dashboard („Übersicht“): Widget-Raster

Die Übersicht ist eine **frei anordnbare Widget-Fläche**.

**Raster:**
```css
.dash-grid {
  --dash-unit: clamp(158px, 15vw, 176px);   /* Zeilenhöhe = Kachel-Grundmaß */
  --dash-gap: 14px;
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  grid-auto-rows: minmax(var(--dash-unit), auto);
  grid-auto-flow: row dense;                 /* Lücken werden aufgefüllt */
  gap: var(--dash-gap);
}
```

| Größe | Desktop (12 Sp.) | Tablet bis 1099 px (6 Sp.) | Handy bis 699 px (2 Sp.) |
| --- | --- | --- | --- |
| `s` | 3 Spalten | 3 | 1 |
| `m` | 6 | 3 | 2 |
| `l` | 12 | 6 | 2 |
| `--tall` | zwei Zeilen hoch | | |

**Widget-Anatomie:**
```html
<section class="dash-w dash-w--m dash-w--{id} [dash-w--blue|red|yellow|ink] [dash-w--tall]">
  <div class="dash-w-head"><h2 class="dash-w-title">Heute</h2></div>   <!-- 0,75rem, 800, keine Großbuchstaben -->
  <div class="dash-w-body">…</div>
</section>
```
Kachel: `--paper`, `1px solid var(--line)`, Radius 2 px, Innenabstand 14 px, `overflow: hidden`. Kacheln mit Text wachsen mit dem Inhalt (`height: auto; min-height: var(--dash-unit)`), reine Grafik-Kacheln haben feste Höhe.

**Registry:** Widgets sind Daten (`widgets.js`): `{ title, sizes: ['s','m'], def: 's', tone: 'blue', tall: (ctx, size) => bool, render(ctx, slot) }`. Eine **Standardanordnung** (`DEFAULT_LAYOUT`) legt Reihenfolge und Größe fest; das Layout je Nutzer liegt am Server. Unbekannte IDs oder Größen werden beim Laden verworfen bzw. auf `def` gesetzt.

**Inhaltstypen und ihre Bildsprache** (Vorbild für neue Domänen):

| Typ | Bildsprache |
| --- | --- |
| Eine Kennzahl | riesige Display-Zahl (`.dash-w-big`), kleine Einheit dahinter (`<small>` 0,42em) |
| Fortschritt heute | Halbbogen-SVG, Strich 13 px |
| Ziel | Ring-SVG |
| Serie / Strähne | sieben Punkte (gefüllt = erfüllt) |
| Aktivität über Wochen | Mini-Heatmap 7 Zeilen x 16 Wochen |
| Menge pro Monat | gestapelte farbige Buchrücken (Balken bis 11 px hoch, bei vielen Büchern in allen Monaten gleich viel flacher) |
| Woche | sieben Balken (immer sieben Kalendertage, auch ohne Eintrag), heutiger in Rot, Rest 28 % Deckkraft |
| 30 Tage | dünne Balken ohne Beschriftung, heutiger in Rot |
| Vergleich | Differenz als große Zahl, darunter zwei Fortschrittsbalken |
| Sammlung | randlose Cover-Wand |
| Zufall | großer gelber Würfel, leicht gedreht (-9°) |
| Zitat | Serif-Text, übergroßes rotes Anführungszeichen unten rechts |
| Begrüßung | gelbe Sonne bzw. Mond |
| Liste | Zeilen mit Mini-Cover (40 px), Haarlinien |
| Leerer Zustand | drei Bauhaus-Grundformen (Kreis, Quadrat, Dreieck) + ein Satz + ein Knopf |

**Farbflächen:** Höchstens **drei** Widgets der Standardanordnung sind farbig (`--blue`, `--red`, `--yellow`, `--ink`). Text darauf in Weiß bzw. Schwarz mit mindestens 4,5:1.

**Anpassen-Modus:**
- Knopf „Anpassen“ im Seitenkopf (Desktop) bzw. als Textlink **am Ende der Widgets** (Handy, `.dash-customize-foot`). Im Modus heißt der Knopf „Fertig“.
- Hinweisleiste `.dash-edit-bar` (gestrichelter Tinten-Rahmen, `--paper-2`): ein Satz Anleitung + „Zurücksetzen“.
- Jede Kachel bekommt eine Werkzeugleiste als erste Zeile (`.dash-w-tools`): Griff (nur Desktop), Größen S/M/L als Mini-Segment, Verschieben, Entfernen. Rahmen wird gestrichelt, `--dash-unit` wächst auf 224 px, damit Inhalt sichtbar bleibt.
- Darunter eine **Galerie** aller verfügbaren Widgets mit echter, verkleinerter Vorschau (`zoom: 0.44`).
- Tastatur: `Alt + ↑/↓` verschiebt das markierte Widget. Ziehen mit Maus und Finger.

### 12.2 Sammlungsseite („Bücher“): Regale oder Raster

```
page-head            "27 Bücher" / BÜCHER / [Auswählen]
Hinweis-Streifen     nur wenn etwas zu tun ist (Vorschläge, Leihfrist), Farbstrich links
toolbar              Suchfeld (wächst) · [Filter (n)]
  toolbar-filters    Desktop: Fläche unter der Leiste; Handy: Blatt von unten
Inhalt               Regale (horizontal) ODER Raster (normal), umschaltbar
bulk-bar             nur im Auswahlmodus, sticky unten
```

- **Ein Weg zum neuen Buch:** „+ Buch“ in der Kopfzeile. Keine zweite Eingabeleiste auf der Seite.
- **Regale:** `.shelf-section` mit Kopf und horizontal scrollender Reihe (`.shelf-row`, `scroll-snap-type: x proximity`, Karten 176 px x `--cover-scale`). Pfeilknöpfe zum Schieben nur am Desktop.
- **Raster:** `grid-template-columns: repeat(auto-fill, minmax(min(100%, calc(172px * var(--cover-scale))), 1fr)); gap: 24px 18px;`
- **Filter:** Der Knopf heißt „Filter“ und zeigt die Anzahl aktiver Filter in Klammern. Auf dem Handy öffnet er ein **Blatt von unten** (`border-radius: 18px 18px 0 0`, max. 82dvh, Kopf mit Titel „Filter“ und Knopf „Fertig“, Abdunklung dahinter). Innen: Segmente für Bestand und Status, Auswahllisten für Regal, Genre, Tag, Besitz, Sortierung, unten Aktionen in voller Breite.
- **Mehrfachauswahl:** Symbolknopf im Seitenkopf schaltet den Modus. Ausgewählte Karten: 3 px roter Rahmen + rotes Häkchen-Kästchen oben links. Die Leiste `.bulk-bar` ist am Desktop **invertiert** (Tinte als Fläche, Papier als Text), auf dem Handy Glas mit 20 px Radius.

### 12.3 Karte eines Objekts (Buchkarte)

```html
<article class="book-card">
  <div class="book-cover-wrap">
    <div class="book-cover-frame">               <!-- 2:3, Rahmen line-strong, Radius 2 -->
      <img class="book-cover-img"> | .cover-fallback
      <span class="cover-fmt">…Format…</span>
      <div class="cover-progress"><div class="cover-progress-fill"></div></div>   <!-- 5 px, rot -->
    </div>
  </div>
  <a class="book-card-link book-card-link--stretched" href="#/book/…">
    <span class="book-title">…</span>            <!-- 0,9375rem fett, 2 Zeilen -->
  </a>
  <span class="book-author">…</span>             <!-- 0,8125rem muted, 1 Zeile -->
  <div class="book-foot">…Bewertung, Jahr…</div>
  <div class="cover-badge-stack">…Status, Besitz, Priorität…</div>
</article>
```

- Die ganze Karte ist klickbar über einen gestreckten Link (`::after { inset: 0 }`); Knöpfe in der Karte liegen darüber (`z-index`).
- Badges sind **nur Zustände** (Liest, Gelesen, Abgebrochen, Format, Ohne Datei, Privat, Geteilt), nie Werbung.
- **Platzhalter ohne Bild:** `--surface`-Fläche mit Titel in Serif oben, Autor fett darunter und einem Streifen aus Kreis, Quadrat und Viertelkreis am unteren Rand. Welche der vier Folgen erscheint, hängt an der ID (`data-accent`). Der Streifen kommt aus dem CSS und kostet kein Element. Weitere Stile wählbar (Bauhaus, Konstruktiv, Memphis, Leinen, …).
- Auf dem Bild stehen nur Format und Fortschritt. Status, Besitz und Priorität stehen unter dem Cover, damit kein Titel verdeckt ist.
- Overlays auf dem Cover sind abschaltbar (Fortschritt, Format, Bewertung, Status, Serie, Lesezeit) über `data-*` am `<html>`.

### 12.4 Detailseite

**Handy:** Kopf als Raster `Cover (6,5rem) | Titel, Autor, Reihe, Fortschritt` → Hauptaktionen (volle Breite, je `flex: 1 1 9rem`) → sticky Tabs → Teil.
**Desktop (ab 961 px):** zwei Spalten. Links das Cover (max. 300 px, **sticky**), rechts Titel, Hauptaktion, Tabs, Teil.

```css
.book-page { display: grid;
  grid-template-columns: minmax(15rem, 19rem) minmax(0, 1fr);
  grid-template-areas: "back back" "cover info" "cover actions" "cover tabs" "cover parts"; }
```

- Titel in **Serif** (`.detail-title`), Autor fett und als Link unterstrichen, Fortschritt als 0,5rem hoher Balken mit roter Füllung.
- Fakten als Definitionsliste mit zwei Spalten (`.book-facts`: `max-content | 1fr`), Weiteres hinter „Mehr Angaben“.
- Ziel des Umbaus (gemessen bei 390 x 844): erster Blick unter 1100 px Höhe und unter 25 Bedienelemente.

### 12.5 Entdecken: einklappbare Bereiche

Jeder Bereich ist ein Panel mit `<details>`; die Zusammenfassung trägt `h2.shelf-title` + `.meta-label`, rechts ein `+` bzw. `–`. Welche Bereiche zu sind, merkt sich `localStorage` (`web/js/fold.js`). Am Handy starten OpenLibrary, Linksammlung und Buchuniversum zugeklappt. Lange Listen zeigen zuerst 3 (Handy) oder 6 bis 10 Einträge und darunter „Alle … ansehen“. Eine Auswahl aus mehr als fünf Listen ist ein Auswahlfeld, keine Knopfreihe. Reihenfolge: das Spielerische oben (Überraschung), das Persönliche (aus deinem Regal, Mitleser), dann das Allgemeine (Bestenlisten, externe Empfehlungen, Linksammlung), die große Grafik (Buchuniversum) zuletzt.

### 12.6 Statistik

```
page-head        Jahr · Jahresrückblick
kpi-grid         4 KPI-Karten: Bücher, Seiten, Bewertung, Autoren
Lesetage         Lesesträhne, Rekord, Heatmap
charts-grid      Bücher und Seiten pro Monat, der Schalter „Am Ende / Verteilt“ steht am Diagramm
Aufklappbar      Lesejahr, Leseziele, Leseprofil, Ungelesene Bücher, Genres, Bewertungen, Autoren, Rekorde, Zuletzt gelesen
stats-foot       Als PNG
```
Am Handy sind alle aufklappbaren Bereiche am Anfang zu, am Desktop nur die reinen Listen. Die Zeile unter dem Titel nennt das Wichtigste schon im zugeklappten Zustand. Sind alle Werte gleich, entfallen die Balken. Rot steht nie für einen Messwert, erreichte Ziele sind grün.

KPI-Karte: `--surface`, Haarlinie, **3 px Farbstrich oben**, Radius 2 px, Innenabstand 18 px; Label als `.meta-label` oben, Zahl in Display unten, Untertitel `.kpi-sub`. Tabellen werden auf dem Handy zu gestapelten Zeilen (`thead` ausgeblendet).

### 12.7 Listen-Seite (Zitate)

Liste zuerst. Im Seitenkopf „Zitat hinzufügen“ (öffnet das Formular) und „Zitate wiederholen“, darunter Suche und „Filter (n)“, der die Segmente öffnet. „Importieren und exportieren“ liegt zugeklappt am Ende der Seite. Zitatkarte: Serif-Text, Quelle als `.meta-label`, Aktionen klein darunter.

### 12.8 „Mehr“ (Handy)

Ruhige Zeilen ohne Karten, in **drei Gruppen**, jede Gruppe mit einer kräftigeren Linie oben (`--line-strong`):

1. Konto-Zeile (Name groß, „Konto“ als Meta) → führt zu `#/settings/konto`
2. **Lesen und Auswerten:** Statistik, Zitate, Lesekreis (Zähler)
3. **Verwalten:** Vorschläge (Zähler), Anfragen (Admin, Zähler), Regale (Anzahl), Tags (Anzahl), Zufälliges Buch
4. **Darstellung und Konto:** Modus-Umschalter in der Zeile, Einstellungen, Öffentliche Seite ↗, Abmelden (rot)

Zeile `.more-row`: Symbol 24 px links (`--ink-2`), Name 1rem halbfett, Zähler rechts fett `tabular-nums`, Haarlinie unten, min. 44 px.

### 12.9 „Suche“ (Handy)

Großes Feld (52 px, 1,0625rem). Ohne Eingabe: Schnellwahl als runde Chips (Regale, Tags mit Zähler). Mit Eingabe: gruppierte Treffer (Bücher, Regale, Seiten, Einstellungen), jede Gruppe mit `.meta-label`-Titel, Treffer als Zeilen. Darunter Aktionen („„X“ hinzufügen“, „In Büchern suchen“).

### 12.10 Reader (Vollbild)

`html.is-reading` blendet Kopfzeile, Fußzeile, untere Leiste und Seitenleiste aus. Inhalt max. 780 px breit, Leiste oben (`.reader-bar` aus dem Kit: Zurück, Kapitelauswahl, Aktionen, Knopf „Schrift“ für Schriftart, Größe, Abstand und Breite), Text in Serif mit Zeilenhöhe 1,72.

Bis 960 px treten beide Leisten beim Weiterlesen zurück (`web/js/reader-bars.js`), unten bleibt eine Zeile mit der Stelle. Ein Tipp auf diese Zeile, Zurückscrollen oder das Ende des Kapitels holt sie wieder. Der Weg zurück liegt außerhalb des Kapitelrahmens, weil Safari Tipps aus Rahmen ohne Skripte nicht meldet.

### 12.11 Öffentliche Seiten

Ohne Anmeldung, eigene Kopfzeile mit Modus-Umschalter (in der App sitzt er in der Seitenleiste bzw. auf „Mehr“). Einstieg mit großem **3x3-Logo** zentriert über dem Titel (`.pub-hero`, 104 bis 164 px). Nutzerauswahl als volle Zeilen (`.pub-user-card`, min. 58 px). Bereichsnavigation als Anker-Leiste.

---

## 13. Einstellungen

### 13.1 Architektur: Liste plus Unterseiten

Einstellungen sind **keine** lange Seite und **kein** Dialog, sondern eine **Liste mit Unterseiten**, so wie in iOS.

```
#/settings                     Liste
#/settings/{seite}             Unterseite
#/settings/{seite}?sec={id}    Unterseite, Abschnitt aufgeklappt und angescrollt
```

| Gerät | Darstellung |
| --- | --- |
| **Handy (≤ 960 px)** | `#/settings` zeigt **nur** die Liste mit `h1` „Einstellungen“. Eine Unterseite zeigt **nur** ihren Inhalt mit Zurück-Link „← Einstellungen“. |
| **Desktop (≥ 961 px)** | Zwei Spalten: Liste links (200 bis 280 px, **sticky**), Inhalt rechts. `#/settings` zeigt rechts die erste Seite. Kein Zurück-Link. Aktive Zeile mit 3 px rotem Strich innen links. |

### 13.2 Listenzeile

```html
<li><a class="settings-row [is-active]" href="#/settings/darstellung" aria-current="page">
  <span class="settings-row-name">Darstellung</span>     <!-- 1rem, 700 -->
  <span class="settings-row-value">Nacht</span>          <!-- 0,875rem, muted, rechtsbündig -->
</a></li>
```
Die Liste beginnt mit einer **Tintenlinie** oben (`border-top: 1px solid var(--ink)`), Zeilen haben Haarlinien unten. Jede Zeile zeigt rechts den **aktuellen Wert oder Zustand** der Unterseite (z. B. „Öffentlich“, „Nacht“, „3 ohne Cover“, „Verbunden“, „Version 0.3.29“, „2 offene Anfragen“). Das ist Pflicht: der Nutzer soll sehen, was eingestellt ist, ohne hineinzugehen.

### 13.3 Seiten der Bibliothek (Vorlage für eigene Projekte)

| Seite | Wert in der Liste | Inhalt (Blöcke in dieser Reihenfolge) |
| --- | --- | --- |
| **Konto** | Öffentlich / Privat | Profil (Name, öffentliches Profil, Lesekreis-Freigaben) · Abmelden |
| **Darstellung** | Tag / Nacht / Bunt | Modus · Hintergrund (Stil, Stärke, Mustergröße) · Cover und Formate · Seitenbreite (nur Desktop) · Seitenleiste (nur Desktop) |
| **Bibliothek** | „n ohne Cover“ oder „n Bücher“ | Wartung · Bücher zusammenführen · Buch aufteilen, Namen aufräumen, Papierkorb, Speicher (eingeklappt, laden beim Öffnen) · E-Book-Dateien · Import/Export |
| **Geräte und Widgets** | Verbunden / Nicht verbunden | Sync (OPDS, KOSync) · Widgets einbinden |
| **Hilfe** | Version x.y.z | Einrichtung und Tour · Tastenbefehle (nur feiner Zeiger) · Version mit Link zum Release ↗ |
| **Verwaltung** *(nur Admin)* | „n offene Anfragen“ | Öffentliche Ablage · Nacht-Jobs und Backups · Volltextsuche |

**Ordnungsprinzip:** von „über mich“ (Konto) über „wie es aussieht“ (Darstellung) und „meine Daten“ (Bibliothek) zu „Verbindungen nach außen“ (Geräte), „Hilfe“ und zuletzt „Betrieb“ (Verwaltung, nur Admin). Admin-Seiten werden für andere **nicht angezeigt** (nicht nur deaktiviert); das Backend prüft zusätzlich.

### 13.4 Ein Einstellungsblock

```html
<section class="panel settings-panel" id="sec-darstellung">
  <h2 class="panel-title">Modus</h2>
  <p class="hint">Tag, Nacht oder Bunt. Die Auswahl gilt sofort.</p>
  …Bedienelement…
  <details class="settings-more">
    <summary class="settings-more-sum"><span>Weitere Optionen</span></summary>   <!-- "+" / "–" rechts -->
    <div class="settings-more-body">…</div>
  </details>
</section>
```

Regeln:
- **Ein Block = ein Thema = ein Panel** mit `id="sec-…"` (für `?sec=` und die globale Suche). Blöcke stehen im Stapel `.settings-stack` mit 16 px Abstand. Innenabstand 16 px.
- Titel `.panel-title` (Sans, fett, **keine** Großbuchstaben), darunter **ein** kurzer Satz `.hint`, was der Block tut. Kein Absatz Erklärung.
- **Die häufigste Option sichtbar, der Rest hinter „Weitere Optionen“.** Beispiel Cover: Größe und Platzhalterstil sichtbar; Format-Badges, Overlays, Schatten, Buchrücken-Effekt eingeklappt.
- Untergruppe innerhalb eines Blocks: `.settings-sub` (Haarlinie oben, 14 px Abstand) mit eigenem `.panel-title`.
- Alles, was sich **live zeigen** lässt, bekommt eine **Vorschau** direkt im Block (Cover-Einstellungen mit Beispielbüchern, Hintergrund als Vorschaukacheln, Widget-Einbettung mit echter Vorschau).

### 13.5 Welches Bedienelement für welche Einstellung

| Art der Einstellung | Bedienelement | Beispiel |
| --- | --- | --- |
| an / aus | `label.checkbox-row` mit Checkbox (20 px, `accent-color: var(--red)`) und Text rechts | „Beim Start anbieten“ |
| eine aus 2 bis 4 kurzen | `.seg-group` mit `aria-pressed` | Seitenbreite: Schmal · Standard · Breit · Volle Breite; Seite: Links · Rechts |
| Darstellungsmodus | `.mode-switch` | Tag · Nacht · Bunt |
| eine aus 3 bis 7 mit Beschriftung | Radio-Gruppe im `fieldset.field` mit `legend.field-legend` | Größe der Buchcover: Klein · Mittel · Groß |
| eine aus vielen *visuellen* | Kachelauswahl mit Vorschau (`.bg-choice`, `.cs-tile`), gruppiert mit `.meta-label`-Überschriften | Hintergrund: Verläufe · Muster · Szenen |
| eine aus vielen *Textwerten* | `select.select` | Sichtbarkeit im Lesekreis |
| Zahl in einem Bereich | `input[type=range]` mit `<output>` im Label | Stärke 40, Mustergröße 100 % |
| Text | `.field` mit `label` + `.input` | Anzeigename |
| Aktion | `.btn--outline .btn--sm` | „Einrichtung starten“, „Index neu aufbauen“, „Zurücksetzen“ |
| Gefahr | `.btn--danger`, am Blockende | „Alle Daten löschen“ |

### 13.6 Speichern und Rückmeldung

- **Sofort wirksam, kein „Speichern“-Knopf** für einzelne Schalter und Auswahlen. Der Satz im `.hint` sagt das („Gilt sofort.“).
- Serverseitige Änderungen: optimistisch umschalten, bei Erfolg Toast „Gespeichert.“ (`ok`), bei Fehler **den Schalter zurücksetzen** und Toast mit der Fehlermeldung (`error`).
- Gerätebezogene Darstellung: in `localStorage` schreiben, sofort anwenden, kein Toast nötig (das Ergebnis ist sichtbar).
- „Speichern“-Knopf nur bei Formularen mit mehreren Textfeldern, rechts unten in `.form-actions`.
- Jeder Block mit mehreren Optionen KANN ein „Zurücksetzen“ auf Standard haben.

### 13.7 Wo Einstellungen gespeichert werden

| Art | Ort | Begründung |
| --- | --- | --- |
| Konto, Profil, Freigaben, Dateiverhalten, Widget-Layout, Onboarding-Fortschritt | Server (`/api/me/...`) | gilt auf allen Geräten |
| Tag/Nacht (`mh_theme`), Bunt (`mh_bunt`), Hintergrund, Seitenbreite, Seitenleiste (`bib_ui_prefs`), Cover (`bib_cover_prefs`), eingeklappte Bereiche, Schriftgröße im Reader | `localStorage` | Gerätesache, kein Flackern, offline |

Gerätewerte werden **vor dem ersten Zeichnen** von einem kleinen, synchronen Skript gesetzt (`ui-boot.js`, `cover-boot.js`), das dieselben Gültigkeitsregeln wie das Modul anwendet. Eigene Datei, weil die Content-Security-Policy keine Inline-Skripte erlaubt. Gespeicherte Werte tragen eine Versionsnummer (`v: 2`), damit Standardänderungen migriert werden können.

### 13.8 Einstellungen auffindbar machen

- Jede Seite und jeder Block ist über die **globale Suche** erreichbar (Treffergruppe „Einstellungen“).
- Alte Adressen (`#/settings/general?sec=…`) bleiben gültig und leiten auf die neue Unterseite um (`SECTION_PAGE`-Tabelle: Abschnitts-ID → Seite).
- Häufige Einstellungen dürfen **zusätzlich** dort erscheinen, wo sie gebraucht werden (Modus-Umschalter in Seitenleiste und „Mehr“), aber die Einstellungsseite bleibt der Ort, an dem *alles* steht.

---

## 14. Komponenten-Katalog

> **Aktionslisten in Einstellungen:** Mehrere gleichrangige Aktionen stehen als Zeilen (`.tool-list` > `.tool-row`: Name, ein Satz, rechts ein `.btn--outline`), zwei Bereiche nebeneinander in `.settings-cols`. Keine eigene Fläche im Panel, kein gefüllter Knopf je Zeile.

Die gemeinsamen Komponenten sind im Kit definiert (`web/kit/css/components.css`, `shell.css`), nur für die Bibliothek gedachte in `web/css/`. Neue Projekte spielen das Kit ein.

### 14.1 Knöpfe

```css
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-width: 44px; height: 44px; min-height: 44px; padding: 0 18px;
  border-radius: var(--radius-md); border: 1px solid var(--ink);
  font-size: 0.8125rem; font-weight: 700; line-height: 1; white-space: nowrap; }
.btn--sm      { padding: 0 14px; }                                   /* gleiche Höhe, nur schmaler */
.btn--primary { background: var(--ink); color: var(--paper); }       /* Hover: rot */
.btn--accent  { background: var(--yellow); color: #111; border-color: var(--line-strong); }
.btn--outline { background: transparent; border-color: var(--line-strong); }   /* Hover: Tinte gefüllt */
.btn--danger  { background: transparent; color: var(--red); border-color: var(--red); }  /* Hover: rot gefüllt */
.btn-icon-only { width: 44px; padding: 0; }
.icon-btn     { 44 x 44, Rahmen line-strong, Radius 4 }              /* Schließen, Pfeile */
```
- `.btn--sm` ist **nicht kleiner hoch**, nur enger. Es gibt keinen Knopf unter 44 px.
- Symbol im Knopf: `svg.btn-ico` 16 px, Strich 2 bis 2,4, `aria-hidden`. Text in `span.btn-lbl`, damit er bei Platzmangel ausgeblendet werden kann; dann MUSS der Knopf `aria-label` haben.
- Zähler im Knopf: `.btn-badge` (rote Pille, 18 px, Mono-Schrift 0,6875rem).
- `title`-Attribut an **jedem** Knopf und Link mit Funktion (Tooltip am Desktop).

### 14.2 Formularfelder

- `.input`, `.select`, `.textarea`: `--surface`, Rahmen `--line-strong`, Radius 4, 44 px hoch, Text 0,9375rem. Fokus: roter 2-px-Ring, Rahmen `--ink`, Fläche wird `--paper`.
- `.field` = Label oben (0,8125rem fett muted) + Feld, `gap: 6px`. Gruppen als `<fieldset class="field-group">` mit `<legend class="field-legend">`.
- Formularraster: `.form-grid` (`auto-fit, minmax(min(100%, 210px), 1fr)`, gap 14). Aktionen: `.form-actions` rechtsbündig.
- Platzhalter nennen ein Beispiel oder die Suchdomäne („Titel, Autor oder ISBN …“), nie das Label.

### 14.3 Panels und Zeilen

| Komponente | Aussehen | Einsatz |
| --- | --- | --- |
| `.panel` | `--surface`, Haarlinie, Radius 4, Innenabstand 20 | abgeschlossener Block |
| `.panel-head` | Flex, Haarlinie unten, 14 px Abstand; Schließen-Kreuz bleibt in der Zeile | Kopf eines Panels |
| `.manage-row` | volle Breite, Label fett + Hinweis klein, Haarlinie unten, kein Rahmen | Liste von Aktionen (Verwaltung) |
| `.settings-row`, `.more-row`, `.search-hit` | wie oben, für Navigation | Listen, die zu Unterseiten führen |
| `.file-row`, `.result-card` | `--paper` bzw. `--surface`, Haarlinie, Radius 2 | Liste von Objekten mit Aktionen |
| `.state-box`, `.empty-state` | `--surface`, zentriert, Haarlinie | Laden / leer |

### 14.4 Chips, Badges, Pillen

- `.badge`: 3 x 6 px Innenabstand, Radius 2, 0,8125rem fett. Varianten nach Zustand: `--reading` blau, `--read` grün, `--abandoned` rot, `--library` gelb, `--prio` orange `#C85016`, `--wish` pflaume `#7D2E5E`, `--nofile` Papier mit Rahmen, `--foreign` gestrichelt.
- `.genre-chip`: Rahmen, Papier, nicht klickbar.
- `.shelf-toggle`: klickbarer Chip, 44 px, aktiv gefüllt mit Tinte.
- `.tag-chip`: Farbe vom Nutzer (`--tag-bg`, Textfarbe kontrastberechnet), min. 32 px (als Knopf in Listen 44 px).
- `.conn-pill`: Verbindungsstatus mit Punkt (grün = verbunden).

### 14.5 Einklappen

Einheitliche Bauart für `<details>`: Zusammenfassung min. 44 bis 48 px hoch, fett, Markierung des Browsers ausgeblendet, rechts entweder Chevron (`border-right/bottom: 2px`, 45° → -135°) oder `+`/`–`.
- Chevron: Inhaltsteile (`.book-fold`, `.quotes-fold`).
- `+`/`–`: Abschnitte und „Weitere Optionen“ (`.disc-sum`, `.settings-more-sum`).

### 14.6 Dialoge

- `openModal(title, renderFn, { wide, full })`. Breite 820 px, breit 1120 px, Höhe max. 90vh. Rahmen 1,5 px Tinte, Radius 4.
- Kopf: `.modal-title` (Display, groß) + Schließen `✕` als `.icon-btn`. Inhalt scrollt, Kopf bleibt.
- **Handy:** Blatt von unten (Radius 14 bis 24 px oben, Griff 38 x 4 px, `safe-area` unten), Glas.
- Fokus: beim Öffnen auf Schließen, Fokusfalle mit Tab/Shift-Tab, Hintergrund `inert`, beim Schließen Fokus zurück. `Esc` schließt.
- Dialoge sind für **Aufgaben** (Hinzufügen, Bearbeiten, Teilen, Bestätigen), nicht für Inhalte, die man lesen oder verlinken will.
- **Keine** `window.confirm` / `prompt` in neuem Code (Altlasten werden durch eigene Dialoge mit benannter Aktion ersetzt, T95). Ein Bestätigungsdialog nennt die Aktion im Knopf („Buch löschen“, nicht „OK“).

### 14.7 Toasts

- Unten rechts (Handy: volle Breite über der unteren Leiste). Fläche Tinte, Text Papier, **4 px Strich links**: gelb = Info, grün = ok, rot = Fehler. Radius 2.
- Dauer 4,2 s, mit Aktion 8 s. Optionale Aktion `.toast-action` (z. B. „Rückgängig“) mit Papierrahmen, min. 44 px.
- Ein Satz, endet mit Punkt. Kein Toast für Dinge, die man sieht.

### 14.8 Hinweise und Banner

- `.alert-box`: 1,5 px roter Rahmen (Info: blau), `--surface`. Für Fehler und Wichtiges auf der Seite.
- Hinweis-Streifen am Seitenanfang: `.panel` mit 4 px Farbstrich links, fetter Satz + ein Knopf.
- Globale Banner unter der Kopfzeile: offline (`.offline-banner`), Sitzung abgelaufen (`.session-banner`, `role="alert"`, Knopf „Neu anmelden“).
- Laufender Vorgang (Lese-Timer): eigener Streifen `.reading-timer-strip` über dem Inhalt, `--surface`, Haarlinie unten.

### 14.9 Fortschritt und Bewertung

- Fortschritt auf dem Cover: 5 px, Grund `rgba(16,17,19,.55)`, Füllung rot.
- Fortschritt auf der Detailseite: 0,5rem, Rahmen, Pille, Füllung rot (Lesefortschritt ist überall rot).
- Balkenliste (`.bar-list`): Kopfzeile Name/Zahl, Spur 8 px mit Haarlinie, Füllung Tinte oder Farbe.
- Sterne: fünf `button.star-btn` 44 x 44 mit 28-px-SVG, Halbschritte (zweiter Klick), daneben Wert in Display-Schrift. Sterne im Text in `--yellow-deep`.

### 14.10 Einrichtung und Tour

- **Einrichtungsassistent:** vollflächig, Panel max. 720 px mit 2-px-Tintenrahmen, oben der **dreifarbige Strich** (10 px), Schrittanzeige als 8-px-Balken, Titel in Display-Großbuchstaben, Fußleiste sticky mit „Zurück“ / „Weiter“. „Später“ merkt lokal, „Nicht mehr anzeigen“ am Server. Auf dem Handy ohne Rahmen.
- **Funktions-Tour:** dunkelt alles außer dem echten Zielelement ab (gelber 3-px-Rahmen), Sprechblase mit Display-Titel, Text, „Zurück“ / „Weiter“; auf dem Handy als Blatt unten. Startet **nie von selbst**.

---

## 15. Datenvisualisierung

- **Nur SVG, keine Diagrammbibliothek.** Farben kommen aus den Tokens (`fill: var(--blue)`), dadurch folgen Diagramme Tag/Nacht automatisch.
- Balken: blau (Standard), rot und gelb als zweite/dritte Reihe. Gitterlinien `--line`, Achsentext `--muted` 0,8125rem fett, Werte `--ink`.
- **Heatmap:** Tag: leer = helles Neutral, mehr = kräftigeres Grün, **nie Schwarz**. Nacht: dunkle Skala, **mehr gelesen = heller**. Vier Stufen plus leer. Zellen Radius 2.
- Diagramme erklären sich selbst: Titel als `.shelf-title`, Einheit im Titel oder an der Achse, Zahlen `tabular-nums`.
- Auf dem Handy: Diagramme volle Breite, Tabellen werden zu gestapelten Zeilen.
- Export (PNG) zeichnet dieselben Formen im Canvas nach; Logo und Farben MÜSSEN mit der App übereinstimmen.

---

## 16. Rückmeldung, Zustände, Fehler

| Zustand | Darstellung | Text |
| --- | --- | --- |
| Laden | `.state-box` mit `role="status" aria-live="polite"` | „Lade Bibliothek und Lesestatus …“ (Auslassungszeichen `…` mit Leerzeichen davor) |
| Leer | `.empty-state` bzw. im Widget drei Grundformen | Was fehlt + was man tun kann, ein Knopf |
| Fehler einer Ansicht | `.alert-box[role=alert]` mit „Ursache: …“ und Knopf „Neu laden“ / „Erneut versuchen“ | Klar, ohne Technikjargon, ohne Entschuldigung |
| Fehler einer Aktion | Toast `error`, Bedienelement zurücksetzen | Meldung des Servers |
| Erfolg | Toast `ok` nur, wenn das Ergebnis nicht sichtbar ist | „Gespeichert.“ |
| Destruktiv | sofort ausführen + Toast mit „Rückgängig“ (8 s) | „Buch gelöscht.“ / Aktion „Rückgängig“ |
| Offline | Banner oben, Daten aus Cache | „Offline-Modus (Cache)“ |
| Deaktiviert | `opacity: .45`, `cursor: not-allowed` | Grund als `title` oder `.hint` |

**Ein Klick darf nie folgenlos bleiben.** Jede Aktion erzeugt sichtbare Veränderung, einen Toast oder eine Fehlermeldung.

---

## 17. Sprache und Texte

- **Alles auf Deutsch**, kompakt, Du-Form. Fachbegriffe nur, wo der Nutzer sie kennt (EPUB, OPDS, ISBN).
- **Keine Gedankenstriche** (`—`, Em-Dash) in Code, UI-Texten, Kommentaren oder dieser Doku. Stattdessen Doppelpunkt, Komma oder neuer Satz. Prüfung: `rg -n "—" web/ src/`.
- **Keine Ketten mit Mittelpunkten** („A · B · C“) in der Oberfläche. Die eine wichtige Angabe zeigen oder als Zeilen setzen.
- **Knopftexte** nennen, was passiert („Als gelesen markieren“, „Index neu aufbauen“), Verb am Ende oder Anfang, nie „OK“ oder „Absenden“. In der Bestätigung behält die Aktion ihren Namen.
- **Kurz:** Seitentitel ein Wort. Hinweis ein Satz. Toast ein Satz mit Punkt.
- **Pfeile** nur mit Bedeutung: `←` / `→` für Bewegung (zurück, vor, Regal schieben), `↗` für externe Seiten im neuen Tab. Immer in `<span aria-hidden="true">`. Nie als Schmuck am Knopftext („Weiter →“ ist falsch).
- **Datum:** `TT/MM/JJJJ` (bewusst so festgelegt, siehe `dates.js`). Uhrzeit 24 h.
- **Zahlen:** deutsches Komma (4,5), Tausenderpunkt; Einheiten mit Leerzeichen („18 S.“, „25 Min.“, „40 %“).
- **Anführungszeichen:** deutsch „so“, im Code die typografischen Zeichen verwenden.
- **Auslassung:** echtes `…`, mit Leerzeichen davor bei abgebrochenem Satz („Lade …“).

---

## 18. Barrierefreiheit

- **Tippflächen:** mindestens 44 x 44 px für alles Bedienbare. Kleine Dinge (Links in Text) bekommen Innenabstand oder negative Ränder, damit die Fläche reicht.
- **Fokus:** `:focus-visible { outline: 2px solid var(--red); outline-offset: 3px; }` überall. Nie `outline: none` ohne Ersatz. Zeilen in Listen dürfen den Ring nach innen legen (`outline-offset: -2px`).
- **Sprunglink** „Zum Inhalt springen“ als erstes Element.
- **Semantik:** genau ein `h1` je Ansicht; Landmarken (`header`, `nav[aria-label]`, `main`, `aside`, `footer`); Tabs mit `tablist`/`tab`/`tabpanel`; Umschalter mit `aria-pressed`; Ausklappbares mit `aria-expanded`/`aria-controls`; aktive Navigation mit `aria-current="page"`.
- **Jedes Bedienelement hat einen Namen**, Symbolknöpfe über `aria-label`. Dekorative SVGs `aria-hidden="true" focusable="false"`.
- **Bilder** mit `alt` und festen `width`/`height`.
- **Kontrast** AA in Tag, Nacht und Bunt.
- **Systemeinstellungen** beachten: `prefers-color-scheme` (erster Start), `prefers-reduced-motion`, `prefers-reduced-transparency`. Geplant: `prefers-contrast: more` (T97).
- **Textgröße:** alles in `rem`, Höhen als `min-height`, mit doppelter Schriftgröße bedienbar. iOS-Systemschrift über `font: -apple-system-body`.
- **Beide Ausrichtungen** unterstützen (Querformat-Regel für die untere Leiste).
- **Fokusfalle** in Dialogen und Blättern, Hintergrund `inert`.

---

## 19. Darstellungszustand und Persistenz

Der Zustand der Darstellung steht an zwei Stellen und wird von CSS gelesen:

| Wo | Attribut / Klasse | Werte | Gesetzt von |
| --- | --- | --- | --- |
| `<html>` | `.is-night` | an/aus | Kit `theme-boot.js`, `theme.js` (`mh_theme`, sonst System) |
| `<html>` | `.is-bunt` | an/aus | dito (`mh_bunt`) |
| `<html>` | `.is-reading` | Reader offen | `reader.js` |
| `<body>` | `.is-public-view`, `.has-bottom-nav`, `.has-app-sidebar`, `.is-tour` | Ansichtszustand | Router |
| `<html>` | `data-bg`, `data-bg-kind`, `--bg-int`, `--bg-svg` | Hintergrund | `ui-boot.js`, `ui-prefs.js` |
| `<html>` | `data-page-width` | schmal/standard/breit/voll | dito |
| `<html>` | `data-sidebar`, `data-sidebar-side` | open/closed, left/right | dito |
| `<html>` | `data-cover-*` | Cover-Optionen | `cover-boot.js`, `cover-prefs.js` |

**Regel:** CSS reagiert auf Attribute, JS setzt nur Attribute. Keine Inline-Styles für Darstellungszustände (Ausnahme: berechnete Werte wie Tag-Farben über CSS-Variablen inline).

Alle Umschalter desselben Werts tragen ein gemeinsames Datenattribut (`data-mode-btn="day|night|bunt"`) und werden per Event-Delegation an einer Stelle behandelt, damit Kopf, Seitenleiste, „Mehr“ und Einstellungen immer synchron sind.

---

## 20. Logo und Symbole

### 20.1 Logo

Zwei Marken in `web/js/brand.js`, beide mit festen Markenfarben Gelb `#FBBF00`, Blau `#0A58EA`, Rot `#E6231C`. Der Buchrücken nutzt `currentColor` und folgt Tag, Nacht und Bunt.

| Marke | Code | Einsatz | Mindestgröße |
| --- | --- | --- | --- |
| 3x3-Rasterlogo | `brandMarkGridSvg()`, viewBox `42 42 428 428` | große Ansichten: öffentliche Startseite, Kopf der öffentlichen Nutzerseite, Willkommensschritt der Einrichtung, PNG-Export oben links, künftig Teilbilder, Startbildschirme, Druck | 48 px |
| B-Marke | `brandMarkSvg()`, viewBox `52 52 408 408` | kleine Ansichten: Kopfzeile (26 px, statische Kopie in `index.html`), Favicon, PWA-/App-Icons, Fußzeile des PNG-Exports | 16 px |

- **Schutzraum:** mindestens eine Rasterzelle (ein Neuntel der Markenbreite) frei auf jeder Seite.
- **Farben:** die drei Markenfarben bleiben in jedem Modus gleich. Nur Rücken und die hellere Buchzelle (Rasterlogo, 72 % Deckkraft) folgen `currentColor`.
- **Hintergründe:** Papier- oder Surface-Token oder eine einfarbige Bauhaus-Fläche, auf der der Rücken mindestens 3:1 erreicht. Nie auf Covern oder animierten Mustern.
- **Wortmarke** daneben: Display 900, 1,5rem, Großbuchstaben, `letter-spacing: 0.03em`.
- **Quelle:** `design/icons/logo-static.svg`. Der PNG-Export zeichnet dieselben neun Felder (`drawGridMark` in `stats-export.js`); beide synchron halten.

### 20.2 Symbole

- Eigene Inline-SVGs im Lucide/Feather-Stil: `viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="2"`, `stroke-linecap="round"`, `stroke-linejoin="round"`. Größe 16 px in Knöpfen, 20 px in Leiste und Zeilen. **Keine** Symbolschrift, keine externe Bibliothek.
- Symbole sind je Modul als kleines Objekt hinterlegt (`const ICO = { … }`) und über eine Hilfsfunktion eingesetzt.
- Text-Symbole nur für Modus (☀ ☾ ◈) und Schließen (✕).
- Ein Symbol bedeutet in der ganzen App dasselbe (Würfel = Zufall, Ebenen = Regale, Etikett = Tags, Posteingang = Vorschläge, Regler = Einstellungen, Pfeil aus Kasten = Upload).

---

## 21. Verbote

- NIE Gedankenstriche `—`.
- NIE ganze Sätze, Knöpfe, Tabs oder Etiketten in Großbuchstaben oder gesperrt.
- NIE mehr als ein gefüllter Hauptknopf pro Ansicht.
- NIE Karte in Karte, NIE Schatten als Trenner auf dem Desktop.
- NIE Pillen-Knöpfe, NIE Radien über 4 px im Inhalt.
- NIE Farbverläufe auf Knöpfen oder Panels (Verläufe nur im Seitengrund und als Dreifarb-Strich).
- NIE Glas im Inhalt, NIE Glas am Desktop.
- NIE Bedienelemente unter 44 px, NIE Schrift unter 0,6875rem, NIE `px` für Schriftgrößen.
- NIE Dachzeile über einem Titel, die nur den Ort wiederholt.
- NIE Badges als Werbung („Neu!“, „Beliebt“).
- NIE Pfeile als Schmuck.
- NIE Symbole ohne Text außer Schließen, Zurück, Suche, Mehr (und Auswählen mit `aria-label`).
- NIE eine sechste Position in der unteren Leiste, NIE wechselnde Ziele darin.
- NIE ein Formular als erstes Element einer Inhaltsseite.
- NIE `window.confirm` / `prompt` in neuem Code.
- NIE externe Schriften, CDNs, Tracker, Diagramm- oder UI-Bibliotheken, kein Build-Schritt.
- NIE Animation ohne Nutzeraktion, NIE Bewegung ohne `prefers-reduced-motion`-Weiche.
- NIE Inline-Skripte (CSP).
- NIE einen Klick ohne sichtbare Folge.

---

## 22. Übertragung auf ein neues Projekt

Anleitung für Claude, Schritt für Schritt. Arbeite die Schritte in dieser Reihenfolge ab und hake sie in deiner Aufgabenliste ab.

### Schritt 1: Domäne übersetzen

Bevor du eine Zeile CSS schreibst, lege schriftlich fest:

| Frage | Bibliothek (Beispiel) | Neues Projekt |
| --- | --- | --- |
| Was ist das **Hauptobjekt**, das als Bild/Karte erscheint? | Buch mit Cover 2:3 | z. B. Rezept mit Foto 4:3, Pflanze mit Foto 1:1 |
| Welches Seitenverhältnis hat die Karte? | 2 / 3 | festlegen und überall gleich |
| Was ist die **eine globale Hauptaktion** (gelber Knopf)? | „+ Buch“ | „+ Rezept“ |
| Welche **Zustände** hat ein Objekt (Badges)? | Liest, Gelesen, Abgebrochen | z. B. Geplant, Gekocht, Favorit |
| Welche **fünf Ziele** hat die untere Leiste? | Übersicht, Bücher, Suche, Entdecken, Mehr | Übersicht, {Objekte}, Suche, {Erkunden}, Mehr |
| Welche Ziele zusätzlich am Desktop in der Kopfzeile? | + Zitate, Lesekreis, Statistik | die Einträge der ersten Gruppe von „Mehr“ |
| Welche **Teile** hat die Detailseite (3 bis 5)? | Überblick, Lesen, Zitate, Verwaltung | z. B. Überblick, Zubereitung, Notizen, Verwaltung |
| Welche **Kennzahlen** gehören auf die Übersicht (Widgets)? | Heute, Strähne, Ziel, Seiten | 4 kleine + 1 große + 4 mittlere |
| Welche **Einstellungsseiten**? | Konto, Darstellung, Bibliothek, Geräte, Hilfe, Verwaltung | Konto, Darstellung, {Daten}, {Verbindungen}, Hilfe, Verwaltung |

Die Zuordnung der Farben (Abschnitt 3.2) bleibt **gleich**: Rot = aktiv/Fortschritt/Gefahr, Blau = in Arbeit, Gelb = hinzufügen/bewerten, Grün = erledigt.

### Schritt 2: Fundament aus dem Kit einspielen

Nichts von Hand kopieren. Das Fundament liegt im Repository Bauhaus-Kit und kommt mit `node <Bauhaus-Kit>/tools/sync.mjs <App-Ordner>` in die App: Tokens, Schriften, Komponenten, Shell, Bunt, Hintergründe, Seitenleiste und Reader nach `web/kit/`, Regeln und Prüfwerkzeug nach `kit/`.

- Reihenfolge der Styles: `tokens`, `base`, `components`, `shell`, danach nach Bedarf `backgrounds`, `sidebar`, `reader`, `bunt`, zuletzt die eigenen Dateien.
- `kit/` und `web/kit/` werden nie in der App geändert. Verbesserungen gehen ins Kit und werden neu eingespielt.
- `node kit/check.mjs` prüft die App gegen die Regeln in `kit/RULES.md`.

### Schritt 3: Shell bauen

`index.html` nach 8.1. Kopf-Tabs und untere Leiste mit den Zielen aus Schritt 1. Ein Dialog-Host, ein Toast-Stapel, ein `#view-root`. Hash-Router nach 9.3 mit `freshViewRoot()` und `showRouteError()`. `aria-current="page"` setzt eine Funktion `updateNavActive(tab)` an allen Navigationselementen gleichzeitig.

### Schritt 4: Seiten nach Typ bauen

Für jede Seite den passenden Typ aus Abschnitt 12 wählen und die Reihenfolge aus Abschnitt 10 einhalten:
- Übersicht → Widget-Raster (12.1). Lege eine Widget-Registry an, beginne mit 6 bis 10 Widgets, höchstens drei farbig.
- Sammlung → Regale/Raster mit Werkzeugleiste, Filter-Blatt, Mehrfachauswahl (12.2, 12.3).
- Detail → Kopf + Inhalts-Tabs mit `?teil=` (12.4, 11.2).
- Entdecken/Auswertung → einklappbare Bereiche bzw. KPI + Diagramme (12.5, 12.6).
- Mehr und Suche für das Handy (12.8, 12.9).

### Schritt 5: Einstellungen

Nach Abschnitt 13: Liste plus Unterseiten, Wert rechts in jeder Zeile, ein Panel je Thema, Wichtiges sichtbar, Rest hinter „Weitere Optionen“, sofort wirksam, Gerätesachen in `localStorage` mit Boot-Skript. „Darstellung“ übernimmst du fast vollständig (Modus, Hintergrund, Seitenbreite, Seitenleiste; „Cover und Formate“ wird zu den Kartenoptionen deines Objekts).

### Schritt 6: Feinschliff

- Leere Zustände mit drei Grundformen.
- Toasts mit „Rückgängig“ für destruktive Aktionen.
- Tastenbefehle als Datenliste.
- Einrichtungsassistent mit Dreifarb-Strich (optional).
- Logo: eigenes Motiv in derselben Konstruktion (Rücken in `currentColor` + drei Bauhaus-Formen in Gelb/Blau/Rot auf einem 3x3-Raster), zwei Größen (Raster groß, Marke klein).

### Schritt 7: Prüfen

Abschnitt 23 vollständig durchgehen, in Tag **und** Nacht, bei 390 x 844, 820 x 1180 und 1440 x 900, mit Tastatur und mit 200 % Schriftgröße.

### Minimal-Vorlage (Startpunkt)

```html
<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#F5F2EC" media="(prefers-color-scheme: light)" />
  <meta name="theme-color" content="#101113" media="(prefers-color-scheme: dark)" />
  <title>Projektname</title>
  <script src="/kit/js/theme-boot.js"></script>
  <link rel="stylesheet" href="/kit/css/tokens.css" />
  <link rel="stylesheet" href="/kit/css/base.css" />
  <link rel="stylesheet" href="/kit/css/components.css" />
  <link rel="stylesheet" href="/kit/css/shell.css" />
  <link rel="stylesheet" href="/css/app.css" />
</head>
<body>
  <a class="skip-link" href="#main">Zum Inhalt springen</a>
  <header class="site-header">
    <div class="wrap nav-inner">
      <a class="logo" href="#/" aria-label="Projektname, Start">
        <span class="mark" aria-hidden="true"><!-- B-Marke SVG --></span>
        <span class="wordmark">PROJEKT</span>
      </a>
      <nav class="nav-tabs" aria-label="Hauptnavigation">
        <a href="#/dashboard" class="nav-tab" data-tab="dashboard">Übersicht</a>
        <a href="#/" class="nav-tab" data-tab="overview">Objekte</a>
        <a href="#/discover" class="nav-tab" data-tab="discover">Entdecken</a>
        <a href="#/stats" class="nav-tab" data-tab="stats">Statistik</a>
      </nav>
      <div class="nav-actions">
        <button type="button" class="btn btn--accent btn--sm" id="btn-open-add" title="Objekt hinzufügen">
          <svg class="btn-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          <span class="btn-lbl">Objekt</span>
        </button>
      </div>
    </div>
  </header>
  <div class="app-body">
    <main id="main" class="main-shell" tabindex="-1">
      <div id="view-root" class="wrap">
        <div class="state-box" role="status" aria-live="polite"><p class="meta-label">Lade …</p></div>
      </div>
    </main>
  </div>
  <footer class="site-footer"><div class="wrap footer-inner"><span class="meta-label">PROJEKT</span></div></footer>
  <nav class="mobile-bottom-nav" id="mobile-bottom-nav" aria-label="Hauptnavigation">
    <!-- genau fünf .mbn-item: Übersicht, Objekte, Suche, Entdecken, Mehr -->
  </nav>
  <div class="modal-backdrop" id="modal-backdrop" hidden>
    <div class="modal-dialog" id="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-head">
        <h2 class="modal-title" id="modal-title"></h2>
        <button type="button" class="icon-btn" id="modal-close" aria-label="Dialog schließen" title="Dialog schließen"><span aria-hidden="true">✕</span></button>
      </div>
      <div class="modal-body" id="modal-body"></div>
    </div>
  </div>
  <div class="toast-stack" id="toast-stack" role="status" aria-live="polite"></div>
  <script type="module" src="/js/app.js"></script>
</body>
</html>
```

---

## 23. Abnahme-Checkliste

Vor jedem Commit mit UI-Änderung, in Tag und Nacht, bei 390 x 844 und 1440 x 900:

**Hierarchie**
- [ ] Genau ein `h1` pro Ansicht, Reihenfolge nach Abschnitt 10.
- [ ] Höchstens ein gefüllter Hauptknopf sichtbar.
- [ ] Das Wichtigste ohne Scrollen sichtbar; keine Seite beginnt mit einem Formular.
- [ ] Seltenes ist eingeklappt oder in „Verwaltung“ / „Mehr“.

**Navigation und Tabs**
- [ ] Untere Leiste hat genau fünf Ziele; Namen sind überall gleich.
- [ ] Richtige Tab-Art (Abschnitt 11.5); gewählter Inhalts-Tab steht in der Adresse.
- [ ] Pfeiltasten funktionieren in Tablisten; `aria-selected` / `aria-pressed` / `aria-current` korrekt.
- [ ] Unter- und Detailseiten haben einen Zurück-Link mit Zielnamen.

**Einstellungen**
- [ ] Neue Option liegt auf der richtigen Unterseite in einem Panel mit `id="sec-…"`.
- [ ] Zeile in der Liste zeigt den aktuellen Wert.
- [ ] Wirkt sofort; Fehler setzt den Schalter zurück; Gerätesache in `localStorage` + Boot-Skript.

**Visuell**
- [ ] Nur Tokens, keine neuen Farbwerte (außer begründeten festen Bauhaus-Flächen).
- [ ] Radien 2/4 px, Haarlinien statt Schatten, keine Karte in Karte.
- [ ] Großbuchstaben nur in Display-Titeln.
- [ ] Glas nur auf schwebenden Bedienflächen am Handy.

**Zugänglichkeit**
- [ ] Alle Bedienelemente ≥ 44 x 44 px, Schrift in `rem` ≥ 0,6875rem.
- [ ] Fokusring sichtbar, Dialoge mit Fokusfalle und Rückgabe.
- [ ] Jeder Knopf hat Namen und `title`; Symbole `aria-hidden`.
- [ ] Kontrast AA; bei 200 % Schrift nichts abgeschnitten; kein seitliches Scrollen bei 320 px.
- [ ] Bewegung nur mit `prefers-reduced-motion: no-preference`.

**Texte und Technik**
- [ ] Deutsch, Du-Form, Knopf nennt die Aktion, Datum `TT/MM/JJJJ`.
- [ ] `rg -n "—" web/ src/` ergibt keine Treffer.
- [ ] `./scripts/check-js.sh`, Playwright-Tests, `cargo test` grün (siehe `AGENTS.md`).
- [ ] Cache-Version in `web/sw.js` erhöht, `touch src/assets.rs`.

---

## 24. Datei-Landkarte

| Thema | Datei |
| --- | --- |
| Tokens, Komponenten, Shell, Glas, Bunt | `web/kit/css/` (Kopie aus dem Bauhaus-Kit) |
| Eigene Styles der Bibliothek | `web/css/` |
| Shell, Kopf, untere Leiste, Dialog-Host | `web/index.html` |
| Router, Bücher-Seite, Navigation aktiv setzen | `web/js/app.js` (`renderRoute`, `renderOverview`, `updateNavActive`) |
| Toast, Dialog, Tablist-Tasten, Platzhalter-Cover | `web/js/ui.js` |
| Übersicht und Widgets | `web/js/dashboard.js`, `web/js/widgets.js`, `web/js/widget-embed.js` |
| Detailseite und ihre Teile | `web/js/book-detail.js`, `book-state.js` (Teile, `?teil=`), `book-hero.js`, `book-overview.js`, `book-reading.js`, `book-quotes.js`, `book-manage.js` |
| Einstellungen | `web/js/settings-pages.js` (Liste, Seiten, `SECTION_PAGE`), `ui-prefs.js` (Hintergrund, Breite, Seitenleiste), `cover-settings.js`, `cover-prefs.js` |
| Boot vor dem ersten Zeichnen | `web/js/ui-boot.js`, `web/js/cover-boot.js` |
| Tag / Nacht / Bunt | `web/kit/js/theme.js`, `web/js/theme.js`, `web/js/user-menu.js` |
| Seitenleiste (Desktop) | `web/js/sidebar.js`, `web/js/global-search.js` |
| Mehr / Suche (Handy) | `web/js/more.js`, `web/js/search-page.js` |
| Tastenbefehle | `web/js/shortcuts.js` |
| Logo | `web/js/brand.js`, `design/icons/logo-static.svg` |
| Hintergrundmuster | `web/kit/js/backgrounds.js`, `web/kit/js/bg-patterns.js` |
| Einrichtung und Tour | `web/js/onboarding.js`, `web/js/tour.js` |
| Prüfung nach Apple-Grundsätzen, offene Punkte T95 bis T98 | `docs/APPLE_DESIGN_REVIEW.md` |
| Frühere Design-Audits (Regeln R-xx) | `anti-slop/` |
