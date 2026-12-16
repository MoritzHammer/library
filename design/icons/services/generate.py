#!/usr/bin/env python3
"""Erzeugt die eigenständigen Dienst-Icons (SVG hell/dunkel + PNG 512) und
zeichnet die vorhandenen Home-Assistant-, Immich- und Library-PNGs als SVG nach.

Aufruf aus dem Repo-Wurzelverzeichnis:
    python3 design/icons/services/generate.py

Benötigt: rsvg-convert (librsvg), Pillow, opencv-python-headless (nur für das Nachzeichnen).
Die Formensprache steht in design/icons/services/README.md. Keine Firmenlogos,
nur abstrakte Funktionszeichen.
"""
import os
import subprocess
import sys

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = HERE
SRC = os.path.join(HERE, "..")  # design/icons

# Palette (aus den vorhandenen Icons abgeleitet)
TILE = {"light": "#F4F1EB", "dark": "#151515"}
FG = {"light": "#151515", "dark": "#F4F1EB"}  # Tinte: auf hellem Grund schwarz, auf dunklem hell
BLUE = "#0059E6"
RED = "#E82A1E"
YELLOW = "#F5B501"
S = 512


def ring(cx, cy, ro, ri=None, fill=BLUE):
    ri = ri if ri is not None else round(ro * 0.62)
    return (f'<path fill="{fill}" fill-rule="evenodd" d="'
            f'M{cx-ro} {cy}a{ro} {ro} 0 1 0 {2*ro} 0a{ro} {ro} 0 1 0 {-2*ro} 0Z'
            f'M{cx-ri} {cy}a{ri} {ri} 0 1 0 {2*ri} 0a{ri} {ri} 0 1 0 {-2*ri} 0Z"/>')


def circle(cx, cy, r, fill):
    return f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{fill}"/>'


def rect(x, y, w, h, fill):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="{fill}"/>'


def poly(points, fill):
    pts = " ".join(f"{x},{y}" for x, y in points)
    return f'<polygon points="{pts}" fill="{fill}"/>'


def stroke_line(points, color, width):
    pts = " ".join(f"{x},{y}" for x, y in points)
    return (f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="{width}" '
            f'stroke-linejoin="miter" stroke-linecap="butt"/>')


def half_disc_up(cx, cy, r, fill):
    # Halbkreis oberhalb der Linie y=cy
    return f'<path fill="{fill}" d="M{cx-r} {cy}A{r} {r} 0 0 1 {cx+r} {cy}Z"/>'


def wrap(body, variant, title):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}" width="{S}" height="{S}">'
            f'<title>{title}</title>'
            f'<rect width="{S}" height="{S}" fill="{TILE[variant]}"/>{body}</svg>\n')


def portainer(v):
    return (rect(0, 288, 512, 96, BLUE) + rect(64, 160, 384, 96, RED) + rect(128, 32, 256, 96, YELLOW)
            + circle(440, 336, 20, TILE[v]) + circle(440, 208, 20, TILE[v]) + circle(440, 80, 20, TILE[v]))


def proxmox(v):
    fg = FG[v]
    return (rect(48, 32, 32, 448, fg) + rect(432, 32, 32, 448, fg)
            + rect(112, 48, 288, 112, BLUE) + rect(112, 200, 288, 112, RED) + rect(112, 352, 288, 112, YELLOW)
            + circle(152, 104, 16, TILE[v]) + circle(152, 256, 16, TILE[v]) + circle(152, 408, 16, TILE[v]))


def npm(v):
    fg = FG[v]
    return (stroke_line([(256, 256), (96, 96)], BLUE, 88) + stroke_line([(256, 256), (416, 96)], RED, 88)
            + rect(212, 256, 88, 256, fg) + ring(256, 256, 72, 36, YELLOW)
            + circle(96, 96, 40, fg) + circle(416, 96, 40, YELLOW))


def info(v):
    return (rect(0, 0, 256, 256, YELLOW) + circle(256, 256, 176, BLUE)
            + circle(256, 176, 34, TILE[v]) + rect(224, 232, 64, 152, TILE[v]))


def forgejo(v):
    return (stroke_line([(160, 400), (160, 176)], BLUE, 56)
            + stroke_line([(160, 288), (352, 176)], RED, 56)
            + circle(160, 112, 64, RED) + circle(160, 416, 64, YELLOW) + circle(384, 160, 64, BLUE))


def wud(v):
    return (rect(64, 256, 384, 192, BLUE) + rect(216, 160, 80, 128, RED)
            + poly([(256, 48), (368, 168), (144, 168)], RED) + circle(256, 352, 28, YELLOW))


def ntfy(v):
    return (half_disc_up(256, 256, 136, YELLOW) + rect(120, 256, 272, 96, YELLOW)
            + rect(64, 352, 384, 48, FG[v]) + circle(256, 96, 28, BLUE) + circle(256, 432, 44, RED))


def vaultwarden(v):
    return (rect(64, 64, 384, 384, BLUE) + ring(224, 256, 120, 80, YELLOW) + circle(224, 256, 36, RED)
            + rect(400, 208, 48, 96, FG[v]) + rect(100, 100, 40, 40, FG[v]) + rect(372, 100, 40, 40, FG[v]))


def uptime_kuma(v):
    return (rect(0, 416, 512, 96, BLUE)
            + stroke_line([(0, 288), (128, 288), (192, 128), (288, 384), (352, 256), (512, 256)], RED, 44))


def filebrowser(v):
    return (rect(64, 112, 176, 56, RED) + rect(64, 152, 384, 264, YELLOW)
            + rect(64, 208, 384, 208, YELLOW) + rect(128, 288, 256, 64, FG[v]) + circle(384, 96, 40, BLUE))


ICONS = {
    "portainer": (portainer, "Portainer (Container-Stapel)"),
    "proxmox": (proxmox, "Proxmox VE (Server-Einschübe)"),
    "npm": (npm, "Nginx Proxy Manager (Weiche)"),
    "info": (info, "Info-Webseite (Info-Zeichen)"),
    "forgejo": (forgejo, "Forgejo (Verzweigung)"),
    "wud": (wud, "WUD (Container mit Update-Pfeil)"),
    "ntfy": (ntfy, "ntfy (Glocke)"),
    "vaultwarden": (vaultwarden, "Vaultwarden (Tresor)"),
    "uptime-kuma": (uptime_kuma, "Uptime Kuma (Puls)"),
    "filebrowser": (filebrowser, "Filebrowser (Ordner)"),
}


def trace(src_png, variant, palette):
    """Zeichnet ein 1024px-Raster mit wenigen Flächenfarben als SVG nach."""
    img = Image.open(src_png).convert("RGB").resize((1024, 1024), Image.LANCZOS)
    arr = np.asarray(img).astype(np.int32)
    cols = np.array([[int(c[i:i+2], 16) for i in (1, 3, 5)] for c in palette], dtype=np.int32)
    d = ((arr[:, :, None, :] - cols[None, None, :, :]) ** 2).sum(-1)
    lab = d.argmin(-1)
    parts = [f'<rect width="{S}" height="{S}" fill="{palette[0]}"/>']
    for idx in range(1, len(palette)):
        mask = (lab == idx).astype(np.uint8) * 255
        mask = cv2.medianBlur(mask, 3)
        cnts, hier = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
        segs = []
        for c in cnts:
            if cv2.contourArea(c) < 40:
                continue
            ap = cv2.approxPolyDP(c, 1.6, True).reshape(-1, 2) / 2.0  # 1024 -> 512
            if len(ap) < 3:
                continue
            segs.append("M" + "L".join(f"{x:.1f} {y:.1f}" for x, y in ap) + "Z")
        if segs:
            parts.append(f'<path fill="{palette[idx]}" fill-rule="evenodd" d="{"".join(segs)}"/>')
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}" width="{S}" height="{S}">'
            f'<title>{variant}</title>' + "".join(parts) + "</svg>\n")


def write(name, svg_text):
    svg_path = os.path.join(OUT, name + ".svg")
    png_path = os.path.join(OUT, name + ".png")
    with open(svg_path, "w", encoding="utf-8") as f:
        f.write(svg_text)
    subprocess.run(["rsvg-convert", "-w", str(S), "-h", str(S), svg_path, "-o", png_path], check=True)
    Image.open(png_path).convert("RGBA").save(png_path, optimize=True)


def main():
    for key, (fn, title) in ICONS.items():
        for v in ("light", "dark"):
            write(f"{key}-{v}", wrap(fn(v), v, f"{title} {'hell' if v == 'light' else 'dunkel'}"))
    # Vorhandene Rasterdateien als SVG-Variante (eigene Icons des Nutzers, keine Fremdlogos)
    hom = os.path.join(SRC, "services")
    for name, src_file, variant, pal in [
        ("homeassistant-light", "homeassistant-light-icon.png", "light",
         [TILE["light"], FG["light"], BLUE, RED, YELLOW]),
        ("homeassistant-dark", "homeassistant-dark-icon.png", "dark",
         [TILE["dark"], FG["dark"], BLUE, RED, YELLOW]),
        ("immich-light", "immich-light-icon.png", "light", [TILE["light"], FG["light"], BLUE, RED, YELLOW]),
        ("immich-dark", "immich-dark-icon.png", "dark", [TILE["dark"], FG["dark"], BLUE, RED, YELLOW]),
        ("library-light", "library-dark-icon.png", "light", [TILE["light"], FG["light"], BLUE, RED, YELLOW]),
        ("library-dark", "library-light-icon.png", "dark", [TILE["dark"], FG["dark"], BLUE, RED, YELLOW]),
    ]:
        svg = trace(os.path.join(hom, src_file), variant, pal)
        write(name, svg)
    print("fertig")


if __name__ == "__main__":
    sys.exit(main())
