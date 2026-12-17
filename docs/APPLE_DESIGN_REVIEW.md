# Prüfung nach Apples Designgrundsätzen

Stand: 17.12.2026, Version nach 0.3.27. Maßstab: Human Interface Guidelines (HIG) und App Review Guidelines.

## Ergebnis

- **Als Web-App fürs eigene Netz:** solide Basis, aber nicht bestanden. Das liegt an Hierarchie und Fülle auf dem Handy, nicht am Bauhaus-Stil. Eine eigene Gestaltung ist kein Mangel.
- **Im App Store:** würde mit hoher Wahrscheinlichkeit abgelehnt. Die iOS-App ist eine Hülle um die Webseite (Regel 4.2), und die App bindet mit Anna's Archive einen Dienst ein, für den es keine Erlaubnis der Rechteinhaber gibt (5.2). Für die private Nutzung spielt das keine Rolle.

## Nachtrag zum Umbau in v0.3.29

Umgesetzt sind T89 bis T94 sowie Navigation, Buchseite, mitwachsende Schrift und Einstellungen. Gemessen bei 390 x 844 mit denselben Demodaten:

| Seite | Vorher | Nachher |
| --- | --- | --- |
| Buchseite, erster Blick | 5793 px, 79 Bedienelemente | 1069 px, 23 Bedienelemente |
| Einstellungen | zwei Seiten, zusammen über zehn Bildschirme | Liste plus Unterseiten mit höchstens 2000 px |
| Untere Leiste | fünf bis sechs wechselnde Ziele plus Menü | fünf feste Ziele |

Offen bleiben T95 bis T98. Weiterhin nicht geprüft: Safari, echte iPhones, VoiceOver.

## So wurde geprüft

Echtes Programm mit Demodaten (41 Bücher), Chromium: Handy 390 x 844 in Tag, Nacht und Bunt, Querformat, Tablet 820 x 1180, Desktop 1440 x 900. Zehn Seiten automatisch vermessen (Tippflächen, Schriftgröße, Kontrast, Beschriftung, Überlauf) und die Bildschirmfotos angesehen.

**Nicht geprüft:** Safari und ein echtes iPhone oder iPad, VoiceOver, die iOS-App selbst (nur ihr Code).

## Was schon passt

| Bereich | Befund |
| --- | --- |
| Tippflächen | Fast alle Bedienelemente auf dem Handy sind mindestens 44 x 44 px. Ausnahmen siehe unten. |
| Kontrast | Kein lesbarer Text unter 4,5:1 (große Schrift 3:1) in Tag und Nacht. In Bunt lagen die gemeldeten Stellen auf Verläufen und waren im Bild gut lesbar. |
| Beschriftung | Jedes Bedienelement hat einen Namen für Screenreader, jede Seite genau eine Hauptüberschrift. |
| Anpassung | Kein seitliches Scrollen in den geprüften Größen. Dunkelmodus folgt beim ersten Start dem System. |
| Bewegung, Transparenz | Systemeinstellungen für weniger Bewegung und weniger Transparenz werden beachtet. |
| Material | Durchscheinende Flächen nur für Leisten und Bedienelemente, nicht im Inhalt. |
| Widerruf | Viele Aktionen haben „Rückgängig“ statt einer Rückfrage. |

## Was nicht passt

| Nr. | Befund | Grundsatz | Aufgabe |
| --- | --- | --- | --- |
| 1 | Buchseite auf dem Handy: Titel, Autor und Lesestatus kommen erst nach Cover, Dateien, Regalen und Tags. | Das Wichtigste zuerst | T89 |
| 2 | Öffentliche Seite: In der Nutzerkarte überlappen Name und Zahlen. | Lesbares Layout | T90 |
| 3 | Bücher-Seite: zwei Suchfelder, zwei gleiche „+“ und weitere Symbole ohne Text. | Bedienung ohne Raten | T91 |
| 4 | Untere Leiste: Schrift 9,5 px, dazu „Tipps“ und „Stats“ für „Entdecken“ und „Statistik“. | Mindestens 11 pt, einheitliche Namen | T92 |
| 5 | Übersicht und Zitate beginnen mit einem Formular. Die Inhalte stehen darunter. | Inhalt vor Eingabe | T93 |
| 6 | Ganze Erklärsätze in Großbuchstaben. | Lesbarkeit | T94 |
| 7 | 32 Rückfragen und Eingaben über Browser-Fenster (`confirm`, `prompt`). | Klare Dialoge mit benannter Aktion | T95 |
| 8 | Kalender auf dem Handy: 365 Tippziele mit 12 x 12 px. | Mindestens 28 pt, üblich 44 pt | T96 |
| 9 | Farbfelder der Tags (36 px), Link „Mehr“ (20 px hoch), Regler (16 px hoch). | Tippflächen | T96 |
| 10 | Platzhalter-Cover trennen Namen mitten im Wort („THOMA S MANN“). | Lesbarer Text | T90 |
| 11 | PWA ist auf Hochformat festgelegt. | Beide Ausrichtungen, besonders auf dem iPad | T97 |
| 12 | Keine Reaktion auf die Systemeinstellung für mehr Kontrast. | Bedienungshilfen | T97 |
| 13 | iOS-Hülle: feste Schriftgrößen im Einrichtungsbildschirm. | Dynamische Schrift | T98 |

## Bewusst so gelassen

- **Datum `TT/MM/JJJJ`:** Apple empfiehlt das Format der Region (`17.12.2026`). Die Reihenfolge hast du in T20 so festgelegt.
- **Bauhaus-Stil, eigene Schriften, kleine Ecken:** gehören zur Identität der App.

Größere Umbauten (Navigation, Buchseite, Textskalierung, native App) stehen nicht hier, weil sie erst entschieden werden müssen.

## Quellen

- HIG: [Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility), [Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons), [Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars), [Layout](https://developer.apple.com/design/human-interface-guidelines/layout), [Materials](https://developer.apple.com/design/human-interface-guidelines/materials), [Alerts](https://developer.apple.com/design/human-interface-guidelines/alerts), [Settings](https://developer.apple.com/design/human-interface-guidelines/patterns/settings)
- [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
