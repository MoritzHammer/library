// Zeichnungen für Buchrücken und Regal-Deko.
import { html } from '/kit/js/dom.js';

const FILLS = ['red', 'blue', 'yellow', 'ink', 'green', 'muted', 'ink2'];

// FNV-1a Hash für deterministische Buchrücken-Details.
export function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// Mulberry32 PRNG aus dem Hash.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const int = (r, lo, hi) => Math.round(lo + r() * (hi - lo));
export const pick = (r, list) => list[Math.floor(r() * list.length)];

// SVG-Rückenmotive (60 x 280) für alle Stile aus cover-prefs.js (ruhig und lesbar gehalten).
export const SPINE_ART = {
  bauhaus(r) {
    const band = pick(r, ['red', 'blue', 'yellow', 'green']);
    return html`${[html`<rect class="f-paper" width="60" height="280"/>`,
      html`<rect class="f-${band}" x="0" y="0" width="60" height="${int(r, 24, 38)}" opacity=".72"/>`,
      html`<circle class="f-${pick(r, FILLS)}" cx="30" cy="${int(r, 224, 246)}" r="${int(r, 9, 13)}" opacity=".55"/>`,
      html`<rect class="f-ink" x="0" y="264" width="60" height="5" opacity=".75"/>`]}`;
  },
  constructivist(r) {
    return html`${[html`<rect class="f-paper" width="60" height="280"/>`,
      html`<polygon class="f-red" points="0,18 60,34 60,54 0,38" opacity=".68"/>`,
      html`<rect class="f-ink" x="10" y="${int(r, 224, 240)}" width="40" height="10" opacity=".72"/>`,
      html`<circle class="f-blue" cx="30" cy="254" r="6" opacity=".65"/>`]}`;
  },
  memphis(r) {
    const bg = pick(r, ['paper', 'paper', 'yellow', 'blue']);
    const accent = bg === 'paper' ? pick(r, ['red', 'blue', 'green']) : 'paper';
    return html`${[html`<rect class="f-${bg}" width="60" height="280" opacity="${bg === 'paper' ? '1' : '.28'}"/>`,
      html`<rect class="f-${accent}" x="0" y="0" width="60" height="18" opacity=".65"/>`,
      html`<circle class="f-${pick(r, FILLS)}" cx="30" cy="36" r="6" opacity=".55"/>`,
      html`<path class="s-${accent}" fill="none" stroke-width="2" d="M12 246l12-10l12 10l12-10" opacity=".65"/>`]}`;
  },
  clothbound(r) {
    const bg = pick(r, ['red', 'blue', 'green', 'ink']);
    return html`${[html`<rect class="f-${bg}" width="60" height="280" opacity=".88"/>`,
      html`<rect class="s-paper" x="6" y="10" width="48" height="260" fill="none" stroke-width="1" opacity=".2"/>`,
      html`<rect class="f-yellow" x="0" y="22" width="60" height="2.5" opacity=".75"/>`,
      html`<rect class="f-yellow" x="0" y="254" width="60" height="2.5" opacity=".75"/>`]}`;
  },
  poster(r) {
    return html`${[html`<rect class="f-${pick(r, ['ink', 'red', 'blue'])}" width="60" height="280" opacity=".86"/>`,
      html`<circle class="f-${pick(r, ['yellow', 'paper'])}" cx="30" cy="34" r="10" opacity=".75"/>`,
      html`<rect class="f-yellow" x="0" y="242" width="60" height="4" opacity=".85"/>`,
      html`<rect class="f-paper" x="0" y="250" width="60" height="22" opacity=".85"/>`]}`;
  },
  aurora(r) {
    return html`${[html`<rect class="f-ink" width="60" height="280"/>`,
      html`<ellipse class="f-${pick(r, ['blue', 'green'])}" cx="30" cy="${int(r, 50, 90)}" rx="34" ry="54" opacity=".36"/>`,
      html`<ellipse class="f-${pick(r, ['green', 'yellow'])}" cx="30" cy="${int(r, 190, 230)}" rx="32" ry="48" opacity=".26"/>`]}`;
  },
  vista(r) {
    return html`${[html`<rect class="f-${pick(r, ['blue', 'muted'])}" width="60" height="280" opacity=".35"/>`,
      html`<circle class="f-yellow" cx="30" cy="34" r="9" opacity=".72"/>`,
      html`<path class="f-green" d="M0 226Q30 212 60 228V280H0Z" opacity=".62"/>`,
      html`<path class="f-ink" d="M0 252Q30 242 60 254V280H0Z" opacity=".72"/>`]}`;
  },
  marbled(r) {
    const cols = ['red', 'blue', 'yellow', 'green', 'muted'];
    const s = [html`<rect class="f-paper" width="60" height="280"/>`];
    for (let i = 0; i < 4; i += 1) {
      const y = 14 + i * 68 + int(r, -4, 4);
      const a = int(r, 4, 9);
      s.push(html`<path class="f-${pick(r, cols)}" opacity=".24" d="M0 ${y}C20 ${y - a} 40 ${y + a} 60 ${y}V${y + 34}C40 ${y + 34 + a} 20 ${y + 34 - a} 0 ${y + 34}Z"/>`);
    }
    return html`${s}`;
  },
  paperback(r) {
    const band = pick(r, ['red', 'blue', 'green', 'yellow']);
    return html`${[html`<rect class="f-paper" width="60" height="280"/>`,
      html`<rect class="f-${band}" x="0" y="0" width="60" height="${int(r, 24, 34)}" opacity=".78"/>`,
      html`<rect class="f-${band}" x="0" y="246" width="60" height="34" opacity=".78"/>`,
      html`<rect class="f-ink" x="0" y="36" width="60" height="2.5" opacity=".65"/>`]}`;
  },
};

// Alle Boden-SVGs schließen exakt bei y = viewBox-Höhe ab, damit nichts schwebt.
export const PLANT_SVGS = [
  // Großer Kugelkaktus mit Blüte im Tontopf
  () => html`${[html`<svg viewBox="0 0 44 54" width="44" height="54" aria-hidden="true" focusable="false">`,
    html`<ellipse class="f-green" cx="22" cy="22" rx="11.5" ry="14"/>`,
    html`<path class="s-paper" d="M22 9v24M16 12c-2.5 5-2.5 14 0 19M28 12c2.5 5 2.5 14 0 19" fill="none" stroke-width="1.2" opacity=".55"/>`,
    html`<circle class="f-yellow" cx="22" cy="7.5" r="3.2"/>`,
    html`<circle class="f-red" cx="22" cy="7.5" r="1.4"/>`,
    html`<polygon class="f-red" points="9,35 35,35 31,54 13,54"/>`,
    html`<rect class="f-red" x="7" y="32" width="30" height="5" rx="1.5"/>`,
    html`<rect class="f-ink" x="7" y="32" width="30" height="5" rx="1.5" opacity=".14"/>`,
    html`</svg>`]}`,
  // Hohe Zimmerpflanze / Monstera-Spross im Streifentopf
  () => html`${[html`<svg viewBox="0 0 48 68" width="48" height="68" aria-hidden="true" focusable="false">`,
    html`<path class="s-ink" d="M24 44V16M24 34l-9-8M24 26l10-7" fill="none" stroke-width="2" stroke-linecap="round"/>`,
    html`<path class="f-green" d="M16 28C7 26 4 17 8 11c5 1 10 8 8 17z"/>`,
    html`<path class="f-green" d="M24 20c-1-9 3-15 9-16 3 6-1 14-9 16z"/>`,
    html`<path class="f-green" d="M28 31c6-6 14-5 16 0-3 6-10 7-16 0z"/>`,
    html`<path class="f-green" d="M24 38c-5-2-9 1-8 5 4 2 7-1 8-5z" opacity=".85"/>`,
    html`<polygon class="f-paper" points="12,44 36,44 33,68 15,68"/>`,
    html`<polygon class="s-ink" points="12,44 36,44 33,68 15,68" fill="none" stroke-width="1.5"/>`,
    html`<rect class="f-blue" x="13" y="53" width="22" height="5"/>`,
    html`</svg>`]}`,
  // Breite Sukkulente / Rosette im gelben Topf
  () => html`${[html`<svg viewBox="0 0 48 44" width="48" height="44" aria-hidden="true" focusable="false">`,
    html`<ellipse class="f-green" cx="15" cy="21" rx="9" ry="5" transform="rotate(-28 15 21)"/>`,
    html`<ellipse class="f-green" cx="33" cy="21" rx="9" ry="5" transform="rotate(28 33 21)"/>`,
    html`<ellipse class="f-green" cx="24" cy="15" rx="6" ry="9.5"/>`,
    html`<ellipse class="f-yellow" cx="24" cy="18" rx="3" ry="4.5" opacity=".45"/>`,
    html`<polygon class="f-yellow" points="9,26 39,26 35,44 13,44"/>`,
    html`<rect class="f-ink" x="9" y="26" width="30" height="3" opacity=".2"/>`,
    html`</svg>`]}`,
  // Hohes Farnbüschel im dunklen Topf
  () => html`${[html`<svg viewBox="0 0 50 62" width="50" height="62" aria-hidden="true" focusable="false">`,
    html`<path class="f-green" d="M25 38C15 31 8 20 11 10c6 5 11 14 14 28z"/>`,
    html`<path class="f-green" d="M25 38c3-13 9-22 15-26 2 9-3 20-15 26z"/>`,
    html`<path class="f-green" d="M25 38C20 24 21 13 25 5c4 8 5 19 0 33z" opacity=".9"/>`,
    html`<path class="f-green" d="M25 38c-8-4-14-3-16 2 5 3 11 2 16-2z" opacity=".82"/>`,
    html`<polygon class="f-ink" points="12,38 38,38 35,62 15,62"/>`,
    html`<rect class="f-yellow" x="10" y="36" width="30" height="4.5" rx="1.2"/>`,
    html`</svg>`]}`,
];

// Topf steht bündig auf dem Brett (Topfboden bei y=50), Ranken hängen 16px über die Regalkante.
export const PLANT_OVERHANG_SVG = () => html`${[html`<svg viewBox="0 0 50 66" width="50" height="66" aria-hidden="true" focusable="false">`,
  html`<circle class="f-green" cx="17" cy="18" r="7.5"/>`,
  html`<circle class="f-green" cx="32" cy="17" r="8"/>`,
  html`<circle class="f-green" cx="25" cy="12" r="7.5"/>`,
  html`<polygon class="f-red" points="10,25 40,25 36,50 14,50"/>`,
  html`<rect class="f-ink" x="10" y="25" width="30" height="3" opacity=".18"/>`,
  html`<path class="s-ink" d="M15 25c-3 12-4 25-2 37M35 25c3 11 4 22 2 33" fill="none" stroke-width="1.6" stroke-linecap="round"/>`,
  html`<circle class="f-green" cx="12" cy="39" r="3.4"/>`,
  html`<circle class="f-green" cx="12" cy="52" r="3.2"/>`,
  html`<circle class="f-green" cx="13" cy="61" r="2.8"/>`,
  html`<circle class="f-green" cx="37" cy="36" r="3.4"/>`,
  html`<circle class="f-green" cx="38" cy="48" r="3"/>`,
  html`<circle class="f-green" cx="37" cy="57" r="2.6"/>`,
  html`</svg>`]}`;

// Ranken, die von oben über die Regalgrenze wachsen.
export const HANGING_VINE_SVGS = [
  () => html`${[html`<svg viewBox="0 0 56 46" width="56" height="46" aria-hidden="true" focusable="false">`,
    html`<path class="s-ink" d="M12 0c2 14 1 26-2 38M30 0c-2 12 0 22 3 32M46 0c1 9 3 16 2 24" fill="none" stroke-width="1.5" stroke-linecap="round"/>`,
    html`<ellipse class="f-green" cx="9" cy="12" rx="4.5" ry="2.8" transform="rotate(-25 9 12)"/>`,
    html`<ellipse class="f-green" cx="15" cy="22" rx="4.5" ry="2.8" transform="rotate(25 15 22)"/>`,
    html`<ellipse class="f-green" cx="10" cy="35" rx="4" ry="2.6" transform="rotate(-15 10 35)"/>`,
    html`<ellipse class="f-green" cx="27" cy="14" rx="4.2" ry="2.6" transform="rotate(20 27 14)"/>`,
    html`<ellipse class="f-green" cx="34" cy="26" rx="4.5" ry="2.8" transform="rotate(-20 34 26)"/>`,
    html`<ellipse class="f-green" cx="48" cy="16" rx="4" ry="2.5" transform="rotate(18 48 16)"/>`,
    html`</svg>`]}`,
  () => html`${[html`<svg viewBox="0 0 46 40" width="46" height="40" aria-hidden="true" focusable="false">`,
    html`<path class="s-ink" d="M14 0c-2 12-1 24 2 34M32 0c2 10 1 18-1 26" fill="none" stroke-width="1.5" stroke-linecap="round"/>`,
    html`<circle class="f-green" cx="12" cy="10" r="3.4"/>`,
    html`<circle class="f-green" cx="13" cy="21" r="3.2"/>`,
    html`<circle class="f-green" cx="16" cy="32" r="2.8"/>`,
    html`<circle class="f-green" cx="33" cy="11" r="3.2"/>`,
    html`<circle class="f-green" cx="31" cy="23" r="2.8"/>`,
    html`</svg>`]}`,
];

export const EXTRA_DECO_SVGS = [
  // Bauhaus-Leselampe (bündig bei y=64)
  () => html`${[html`<svg viewBox="0 0 48 64" width="48" height="64" aria-hidden="true" focusable="false">`,
    html`<rect class="f-ink" x="10" y="59" width="28" height="5" rx="1.5"/>`,
    html`<path class="s-ink" d="M24 59V24l-8-9" fill="none" stroke-width="2.6" stroke-linecap="round"/>`,
    html`<path class="f-yellow" d="M9 17l13-10 10 12-16 6z"/>`,
    html`<circle class="f-red" cx="24" cy="42" r="2.6"/>`,
    html`</svg>`]}`,
  // Kleiner Globus auf Ständer (bündig bei y=58)
  () => html`${[html`<svg viewBox="0 0 46 58" width="46" height="58" aria-hidden="true" focusable="false">`,
    html`<rect class="f-ink" x="13" y="53" width="20" height="5" rx="1.5"/>`,
    html`<path class="s-ink" d="M23 53v-7" fill="none" stroke-width="2.4"/>`,
    html`<path class="s-ink" d="M13 10a16 16 0 0 1 0 32" fill="none" stroke-width="2" stroke-linecap="round"/>`,
    html`<circle class="f-blue" cx="24" cy="26" r="13"/>`,
    html`<path class="f-green" d="M17 19c4-2 8 1 9 4-2 3-5 4-9 2zM27 28c3-1 6 1 6 5-3 2-6 1-6-5z" opacity=".85"/>`,
    html`<circle class="s-ink" cx="24" cy="26" r="13" fill="none" stroke-width="1.4"/>`,
    html`</svg>`]}`,
  // Gerahmter Mini-Kunstdruck (bündig bei y=56)
  () => html`${[html`<svg viewBox="0 0 42 56" width="42" height="56" aria-hidden="true" focusable="false">`,
    html`<rect class="f-paper" x="3" y="4" width="36" height="52" rx="1.5"/>`,
    html`<rect class="s-ink" x="3" y="4" width="36" height="52" rx="1.5" fill="none" stroke-width="2.5"/>`,
    html`<circle class="f-red" cx="21" cy="23" r="8"/>`,
    html`<rect class="f-blue" x="11" y="36" width="20" height="9"/>`,
    html`<rect class="f-yellow" x="11" y="11" width="8" height="5"/>`,
    html`</svg>`]}`,
  // Sanduhr (bündig bei y=48)
  () => html`${[html`<svg viewBox="0 0 34 48" width="34" height="48" aria-hidden="true" focusable="false">`,
    html`<rect class="f-ink" x="5" y="4" width="24" height="4" rx="1"/>`,
    html`<rect class="f-ink" x="5" y="44" width="24" height="4" rx="1"/>`,
    html`<path class="s-ink" d="M9 8c0 10 8 13 8 16s-8 6-8 16M25 8c0 10-8 13-8 16s8 6 8 16" fill="none" stroke-width="1.6"/>`,
    html`<polygon class="f-yellow" points="11,42 23,42 17,31" opacity=".88"/>`,
    html`<polygon class="f-yellow" points="12,11 22,11 17,20" opacity=".65"/>`,
    html`</svg>`]}`,
];

// Kompakte Deko für liegende Bücherstapel (bündig am Boden des SVG).
export const STACK_DECO_SVGS = [
  // Kaffeetasse mit Dampf (bündig bei y=38)
  () => html`${[html`<svg viewBox="0 0 42 38" width="42" height="38" aria-hidden="true" focusable="false">`,
    html`<path class="s-ink" d="M14 10c0-3 3-4 1.5-7M22 10c0-3 3-4 1.5-7" fill="none" stroke-width="1.4" stroke-linecap="round" opacity=".6"/>`,
    html`<rect class="f-paper" x="7" y="14" width="22" height="21" rx="2.5"/>`,
    html`<rect class="s-ink" x="7" y="14" width="22" height="21" rx="2.5" fill="none" stroke-width="1.6"/>`,
    html`<path class="s-ink" d="M29 18h4a4 4 0 0 1 0 8h-4" fill="none" stroke-width="1.6"/>`,
    html`<rect class="f-blue" x="8.5" y="21" width="19" height="5"/>`,
    html`<rect class="f-ink" x="4" y="35" width="28" height="3" rx="1"/>`,
    html`</svg>`]}`,
  // Kerze im Halter (bündig bei y=42)
  () => html`${[html`<svg viewBox="0 0 36 42" width="36" height="42" aria-hidden="true" focusable="false">`,
    html`<path class="f-yellow" d="M18 3c3 4 4 8 0 11-4-3-3-7 0-11z"/>`,
    html`<path class="f-red" d="M18 7c1.5 2 2 4 0 6-2-2-1.5-4 0-6z"/>`,
    html`<rect class="f-paper" x="12" y="16" width="12" height="20" rx="1"/>`,
    html`<rect class="s-ink" x="12" y="16" width="12" height="20" rx="1" fill="none" stroke-width="1.4"/>`,
    html`<rect class="f-ink" x="7" y="36" width="22" height="6" rx="1.5"/>`,
    html`</svg>`]}`,
  // Kleine Sukkulente für Bücherstapel
  PLANT_SVGS[2],
  // Kugelkaktus für Bücherstapel
  PLANT_SVGS[0],
];
