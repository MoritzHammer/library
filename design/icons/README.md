# Icon-Quellen

Rohdateien und Entwürfe für das Bibliothek-Logo. Dieser Ordner wird nicht ausgeliefert.
Ausgelieferte, optimierte Icons liegen unter `web/icons/`.

| Datei | Zweck |
| --- | --- |
| `logo-light-2048.png`, `logo-dark-2048.png` | Generierte Vorlagen für Tag- und Nachtmodus |
| `logo-static.svg` | Vektorvorlage, Grundlage für `web/icons/icon*.svg` und `web/js/brand.js` |
| `logo-animated-slide.svg` | Animationsvorlage, umgesetzt als `brand-mark--animated` in `web/css/style.css` |
| `logo-animated-flip.svg` | Alternative Animation, nicht verwendet |

PNG-Icons neu erzeugen: `python3 design/icons/render_pngs.py` (benötigt Playwright mit Chromium).
