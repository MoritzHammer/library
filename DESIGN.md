# DESIGN.md: Bibliothek

> Design Read: Self-hosted personal e-book library & reading statistics web app for technical homelab users, in an authentic Bauhaus / Swiss-Grid visual language derived from `MoritzHammer/info`, dial **ENERGY 2 / RHYTHM 2 / MOTION 1**.

## 1. Dials

- **ENERGY: 2 (Balanced)**: Confident Bauhaus display headings (`Big Shoulders Display`) and crisp hairline grids paired with calm editorial surfaces (`#F5F2EC` / `#101113`), so book covers remain the dominant visual focal point.
- **RHYTHM: 2 (Consistent with deliberate breaks)**: Overview alternates between the compact Quick-Add action bar, horizontal cover shelves (Netflix-style browsing), and a dense multi-column catalog grid; Statistics alternates between a top reading-goal strip, asymmetric 5-KPI row, side-by-side SVG bar charts, breakdown bars, and a structured table.
- **MOTION: 1 (Calm / Hover & micro-feedback only)**: Subtle `-2px` cover lift with `1.025` image zoom inside its frame, `-1px` button hover step / `.985` press scale, and the B mark's red triangle dropping on fine-pointer hover of the header logo (wrapped in `@media (hover: hover) and (prefers-reduced-motion: no-preference)`), plus smooth horizontal shelf scrolling. Zero decorative scroll-jacks, floats, or bouncing elements.

## 2. Visual Identity & Palette (WCAG AA Verified)

- **Core Neutrals (Day / Paper):** `--paper: #F5F2EC`, `--surface: #EAE5DC`, `--ink: #111111`, `--ink-2: #2B2926`, `--muted: #54504A` (6.38:1 to 16.90:1 contrast).
- **Core Neutrals (Night / Matte Graphite):** `--paper: #101113`, `--surface: #181A1F`, `--ink: #F2EFE9`, `--ink-2: #D5D0C6`, `--muted: #A39E94` (6.53:1 to 16.46:1 contrast).
- **Primary Accents (3 Bauhaus Primaries + Semantic Read Green):**
  - `--red` (`#C42222` Day / `#F25C5C` Night): primary interactive focus ring, active nav underline, Netflix-style reading progress bar, destructive confirmation actions.
  - `--blue` (`#144DB3` Day / `#6CA0FF` Night): active reading badge, page-count chart bars, genre bars.
  - `--yellow` / `--yellow-deep` (`#F2B705` / `#7A5400` Day, `#F5C431` Night): star ratings and rating histogram bars.
  - `--green` (`#196A3B` Day / `#4CD484` Night): semantic "Gelesen" / "Bereits vorhanden" status indicator.
- **Identity Motif:** The B mark in the sticky header (see section 6, Logo) paired with uppercase `Big Shoulders Display` section headers, thin `1px` structural hairlines, and crisp `2px`/`4px` corners.

## 3. Typography (Self-Hosted WOFF2, Zero External Font Requests)

- **`Big Shoulders Display` (800–900):** Compact, architectural display headers (`ÜBERSICHT`, `LESESTATISTIK`, shelf titles, KPI numbers) for immediate visual scanning.
- **`Instrument Serif` (400):** Editorial book titles on detail pages, typographic cover fallbacks, and the built-in EPUB reader body for comfortable long-form reading.
- **`Instrument Sans` (400–700):** High-legibility UI controls, metadata strips, tabular numbers (`tabular-nums`), and form inputs.

## 4. Purpose Notes (Purpose-Gate Rules)

- **Directional & External Arrows (R-08):** `←` / `→` are used strictly for directional navigation (horizontal shelf scrolling, back to overview, previous/next EPUB chapter) and `↗` strictly marks external links opening a new tab (Anna's Archive, Wikipedia, OPDS feed). All arrow glyphs are wrapped in `aria-hidden="true"`.
- **Hover Motion (R-19):** The `-4px` book-cover lift confirms clickability on cover cards; the red triangle drop of the B mark in the header carries over the interactive signature from `MoritzHammer/info`. Both are strictly gated behind `@media (hover: hover) and (prefers-reduced-motion: no-preference)`.
- **Badges (R-09):** Used exclusively for real functional states (`Liest`, `Gelesen`, `EPUB`/`MOBI`, `Ohne Datei`, `Bereits vorhanden`), never for marketing labels.
- **Cards & Variation (R-14):** Book cover cards use a uniform `2:3` poster ratio so covers scan like a bookshelf, while KPI tiles, detail panels, and search results each use distinct content-driven layouts.
- **Border Radius (R-11):** Consistent small architectural radii (`--radius-sm: 2px` for covers/badges/chips, `--radius-md: 4px` for buttons/inputs/panels); zero pill-everything styling.
- **Mobile & PWA Liquid Glass Layer (R-10, planned T61):** On mobile viewports (`<= 960px`) and standalone PWA mode (`display-mode: standalone`), floating navigation and control surfaces (`#mobile-bottom-nav`, `.site-header`, `.bulk-bar`, `.toast-stack`, action sheets) may use a deliberate Liquid Glass treatment (max 2-3 simultaneous `backdrop-filter: blur(...) saturate(...)` layers, `0.72-0.84` tinted surfaces for WCAG AA text contrast in Day/Night, crisp inset specular borders, plus `@supports` and `prefers-reduced-transparency` / `prefers-reduced-motion` fallbacks) while keeping the desktop Bauhaus/Swiss-Grid layout solid.

## 5. One-Line Justifications (R-31)

- **Why warm paper / matte graphite palette?** Matches `MoritzHammer/info` directly and keeps colorful book covers as the natural focal point without visual competition.
- **Why Netflix-style horizontal shelves + toggleable grid?** Shelves surface active reads, custom shelves, and recent additions immediately while the grid handles filtered catalog browsing.
- **Why self-hosted WOFF2 fonts?** Preserves full DSGVO compliance and offline homelab operation with zero third-party requests.
- **Why compact 16-44px fluid spacing?** Scales smoothly from 320px phones through tablets to 1360px desktops while keeping tap targets at >= 44x44px.
- **Why SVG charts instead of a JS chart library?** Zero external bundle weight, instant rendering, crisp vector lines, and direct inheritance of Day/Night CSS variables.
- **Why Liquid Glass exclusively on mobile/PWA floating controls?** Keeps desktop Bauhaus clarity intact while giving thumb-driven phone navigation native iOS/Android PWA depth and clear separation over scrolling book covers.

## 6. Logo

Two marks live in `web/js/brand.js`. Both use the same brand colors: yellow `#FBBF00`, blue `#0A58EA`, red `#E6231C`. The spine (book edge) uses `currentColor`, so it follows Tag, Nacht and Bunt.

| Mark | Code | Use it for | Smallest size |
| --- | --- | --- | --- |
| 3x3 grid logo | `brandMarkGridSvg()`, viewBox `42 42 428 428` | Large views: public start page, public user page header, onboarding welcome step, top left of the reading statistics PNG, and future large uses such as share images, start screens and print | 48 px |
| B mark | `brandMarkSvg()`, viewBox `52 52 408 408` | Small views: header bar (top left, static copy in `web/index.html`), favicon (`web/icons/icon.svg`, `icon-light.svg`, `icon-dark.svg`), PWA and app icons, footer of the PNG export | 16 px |

- **Clear space:** keep at least one grid cell (one-ninth of the mark's width) free on every side. Nothing else sits inside that margin.
- **Colors:** the three brand colors stay fixed in every mode. Only the spine and the lighter book cell (grid logo, 72 % opacity) follow `currentColor` / the ink token.
- **Backgrounds:** use the paper or surface tokens, or a plain Bauhaus color field where the contrast of the spine stays at least 3:1. Do not place the mark on top of book covers or on the animated background patterns.
- **Source:** the grid logo is `brandMarkGridSvg()` in `web/js/brand.js`. The PNG export draws the same nine fields in `web/js/stats-export.js` (`drawGridMark`). Keep both in sync when the mark changes. Template: `design/icons/logo-static.svg`.


## 7. Handy zuerst: Regeln gegen Fülle und Vorlagen-Look (17.12.2026)

Maßstab ist 390 x 844. Desktop folgt daraus, nicht umgekehrt.

- **Ein Bildschirm, eine Aufgabe.** Das Wichtigste steht ohne Scrollen oben. Höchstens ein gefüllter Hauptknopf pro Ansicht, seltene Aktionen hinter „Mehr“ oder in „Verwaltung“.
- **Navigation:** fünf feste Ziele in der unteren Leiste (Übersicht, Bücher, Suche, Entdecken, Mehr). Keine zweite Navigation daneben. Name in Leiste, Seitentitel und Suche ist immer derselbe.
- **Großbuchstaben** nur für `.section-title`, `.shelf-title`, `.modal-title` und das Logo (`Big Shoulders Display`). Knöpfe, Etiketten, Hinweise, Tabs: normale Schreibweise ohne Sperrung.
- **Keine Dachzeile** über einer Überschrift, wenn sie nur wiederholt, wo man ist. Keine Ketten mit Mittelpunkten („A · B · C“): die eine wichtige Angabe zeigen oder als Zeilen setzen.
- **Pfeile** nur für Bewegung (zurück, vor, Regal schieben) und `↗` für externe Seiten, nie als Schmuck am Knopftext.
- **Karten sparsam:** Zusammengehöriges trennt Abstand oder eine Haarlinie. Keine Karte in einer Karte.
- **Sätze** stehen in `.hint` oder `.body-copy`, kurze Angaben in `.meta-label`, Überschriften im Panel in `.panel-title`.
- **Knopftexte** nennen, was passiert („Als gelesen markieren“), und behalten ihren Namen in der Bestätigung. Symbole ohne Text nur für Schließen, Zurück, Suche und Mehr.
- **Schriftgrößen** immer in `rem`, mindestens `0.6875rem`. Höhen von Elementen mit Text als `min-height`. Alles muss mit doppelter Schriftgröße bedienbar bleiben.
