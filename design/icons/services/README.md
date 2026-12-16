# Dienst-Icons

Eigene, abstrakte Icons für die Homelab-Dienste. Sie zeigen die Funktion des Dienstes, keine Firmen- oder Projektlogos.

## Formensprache

| Merkmal | Festlegung |
| --- | --- |
| Format | Quadrat, 512 x 512 px, Kachel bis zum Rand gefüllt |
| Ecken | Scharf (keine Rundung). Kreise und Halbkreise sind die einzigen runden Formen |
| Raster | 4 x 4 Felder à 128 px als Grundlage. Die meisten Kanten liegen auf 32-px-Schritten, Ringe und Striche folgen den Maßen oben |
| Flächen | Volle Farbflächen, keine Verläufe, keine Schatten, keine Glanzlichter |
| Strich | Linien 40 bis 56 px (etwa 8 bis 11 % der Kachelbreite) |
| Ring | Außenradius x 0,62 = Innenradius |
| Primärfarben | Blau `#0059E6`, Rot `#E82A1E`, Gelb `#F5B501` |
| Neutral | Tinte `#151515`, Papier `#F4F1EB` |
| Figuren | 2 bis 4 Formen pro Icon, eine Primärfarbe als Hauptfläche |
| Ausnahme | Der Ordner in `documents-*` hat eine schwarze Kontur (vorhandenes Icon, nicht Vorlage) |

## Hell und Dunkel

- **`-light`**: Kachel in Papier `#F4F1EB`. Tinte-Elemente sind `#151515`.
- **`-dark`**: Kachel in Tinte `#151515`. Tinte-Elemente werden zu Papier `#F4F1EB`.
- Die Primärfarben bleiben in beiden Varianten gleich. Die Figur ist identisch, nur Kachel und neutrale Elemente wechseln.

## Namensschema

`<dienst>-<light|dark>.svg` und `<dienst>-<light|dark>.png` (PNG 512 x 512). Die Dateien von `generate.py` folgen diesem Schema.

Die vorhandenen Dateien wurden nicht umbenannt. Zuordnung:

| Dienst | Light (Papier-Kachel) | Dark (Tinte-Kachel) | Hinweis |
| --- | --- | --- | --- |
| Dashboard | `dashboard-icon-light.svg` | `dashboard-icon-dark.svg` | Dateiendung `.svg`, Inhalt ist PNG (150 px) |
| Documents (Paperless-ngx) | `documents-white-icon.svg`, `documents-light-icon.png` | `documents-dark-icon.svg`, `documents-dark-icon.png` | `.svg`-Dateien enthalten PNG (150 px); `documents-light-icon.png` ist JPEG |
| Authelia | `authelia-light-icon.png` | `authelia-dark-icon.png` | `authelia-light-icon.png` ist JPEG |
| Home Assistant | `homeassistant-light.svg`, `homeassistant-light.png` (neu, aus `homeassistant-light-icon.png` nachgezeichnet) | `homeassistant-dark.svg`, `homeassistant-dark.png` | Vorhandene PNG bleiben unverändert |
| Immich | `immich-light.svg`, `immich-light.png` (neu, aus `immich-light-icon.png` nachgezeichnet) | `immich-dark.svg`, `immich-dark.png` | `immich-*-icon.png` sind JPEG-Dateien |
| Library | `library-light.svg`, `library-light.png` (neu) und `library-dark-icon.png` (Papier-Kachel) | `library-dark.svg`, `library-dark.png` (neu) und `library-light-icon.png` (Tinte-Kachel) | Dateinamen der Originale stimmen nicht mit der Kachelfarbe überein: `library-dark-icon.png` ist hell, `library-light-icon.png` dunkel. `library-dark-icon.svg` enthält PNG. `*-v2.png` sind 150 px |

Neu erzeugt mit `generate.py` (nur eigene Formen):

- `portainer` (Container-Stapel), `proxmox` (Server-Einschübe), `npm` (Weiche), `info` (Info-Zeichen), `forgejo` (Verzweigung), `wud` (Container mit Update-Pfeil), `ntfy` (Glocke), `vaultwarden` (Tresor), `uptime-kuma` (Puls), `filebrowser` (Ordner).

Nachgezeichnete Varianten (`homeassistant-*`, `immich-*`, `library-*`) sind Farbflächen der vorhandenen eigenen Icons, auf die Palette reduziert.

## Erzeugen

Aus dem Repo-Wurzelverzeichnis:

    python3 design/icons/services/generate.py

Benötigt `rsvg-convert`, `Pillow` und `opencv-python-headless` (nur für das Nachzeichnen). Das Skript überschreibt nur die Dateien, die es selbst erzeugt, nicht die vorhandenen Icons.

## Prüfung

- Kontaktbogen auf Papier und Tinte, zusätzlich 40 px Vorschau: Alle 13 Dienste sind an Form und Farbe unterscheidbar.
- Ähnlich bleiben Home Assistant und Immich (beide Landschaft mit Sonne). Beide sind eigene Icons des Nutzers und werden nicht verändert.
