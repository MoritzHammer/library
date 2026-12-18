"""Erzeugt die PNG-Icons unter web/icons/ aus web/icons/icon-dark.svg.

Aufruf aus dem Repo-Wurzelverzeichnis: python3 design/icons/render_pngs.py
Benötigt Playwright für Python mit Chromium.
"""
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ICONS = ROOT / "web" / "icons"
SVG = (ICONS / "icon-dark.svg").read_text(encoding="utf-8")

BG = '<rect width="512" height="512" fill="#131416"/>'


def scaled(factor: float) -> str:
    """Verkleinert das Zeichen um die Mitte, der Hintergrund bleibt vollflächig."""
    return SVG.replace(
        BG,
        BG + f'<g transform="translate(256 256) scale({factor}) translate(-256 -256)">',
    ).replace("</svg>", "</g></svg>")


# App-Icons (Startbildschirm): Abstand nach außen wie beim Habits-Icon.
# Dort reicht das Zeichen von 100 bis 412 px (312 von 512), hier von 52 bis 460 px (408 von 512).
PADDED = scaled(312 / 408)
# Maskable: Inhalt in die sichere Zone (Kreis mit 40 % Radius) verkleinern.
MASKABLE = scaled(0.66)

TARGETS = [
    ("icon-192.png", PADDED, 192),
    ("icon-512.png", PADDED, 512),
    ("icon-maskable-512.png", MASKABLE, 512),
    ("apple-touch-icon.png", PADDED, 180),
]


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for name, svg, size in TARGETS:
            page = browser.new_page(viewport={"width": size, "height": size})
            html = (
                "<html><body style='margin:0'>"
                f"<div style='width:{size}px;height:{size}px'>"
                + svg.replace("<svg ", f"<svg width='{size}' height='{size}' ", 1)
                + "</div></body></html>"
            )
            page.set_content(html)
            page.screenshot(path=str(ICONS / name), omit_background=False)
            page.close()
            print("geschrieben:", name)
        browser.close()


if __name__ == "__main__":
    main()
