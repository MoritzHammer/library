// Platzhalter-Cover (T71): kompakte, deterministische SVG-Motive je Buch.
// Farben kommen aus CSS-Klassen (f-*, s-*), die auf Design-Tokens zeigen; dadurch folgen sie Tag/Nacht/Bunt.
// Keine Filter, keine Bilder, keine Fonts im SVG. Der Titel steht als HTML-Text darüber.

import { html } from '/kit/js/dom.js';

const FILLS = ['red', 'blue', 'yellow', 'ink', 'green', 'muted', 'ink2'];
const MEMO_LIMIT = 6000;
const memo = new Map();

// FNV-1a: stabiler Hash für Buch-ID und Titel.
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// Mulberry32: kleiner deterministischer Zufallsgenerator aus dem Hash.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (r, lo, hi) => Math.round(lo + r() * (hi - lo));
const pick = (r, list) => list[Math.floor(r() * list.length)];

// Gleiche Akzent-Logik wie accentFor in ui.js, damit Typografie-Cover unverändert bleiben.
export function accentForId(id) {
  const accents = ['red', 'blue', 'yellow', 'ink'];
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return accents[h % accents.length];
}

const ART = {
  bauhaus(r) {
    return html`${[html`<rect class="f-paper" width="200" height="300"/>`,
      html`<circle class="f-${pick(r, FILLS)}" cx="${int(r, 60, 140)}" cy="${int(r, 70, 130)}" r="${int(r, 44, 70)}"/>`,
      html`<rect class="f-${pick(r, FILLS)}" x="${int(r, 0, 60)}" y="${int(r, 170, 200)}" width="${int(r, 90, 130)}" height="${int(r, 90, 120)}"/>`,
      html`<polygon class="f-${pick(r, FILLS)}" points="200,300 200,${int(r, 190, 230)} ${int(r, 120, 160)},300"/>`,
      html`<rect class="f-ink" x="0" y="${int(r, 270, 290)}" width="200" height="6"/>`]}`;
  },
  constructivist(r) {
    return html`${[html`<rect class="f-paper" width="200" height="300"/>`,
      html`<rect class="f-red" x="-60" y="${int(r, 110, 150)}" width="320" height="${int(r, 36, 54)}" transform="rotate(${-int(r, 20, 40)} 100 150)"/>`,
      html`<rect class="f-ink" x="${int(r, 20, 50)}" y="${int(r, 190, 230)}" width="${int(r, 110, 150)}" height="${int(r, 22, 34)}"/>`,
      html`<circle class="f-blue" cx="${int(r, 140, 170)}" cy="${int(r, 200, 240)}" r="${int(r, 18, 28)}"/>`,
      html`<rect class="f-ink" x="${int(r, 10, 30)}" y="${int(r, 60, 80)}" width="6" height="${int(r, 110, 150)}"/>`]}`;
  },
  memphis(r) {
    // Grundfarbe, Formen und Positionen variieren mit dem Buch-Hash (T88).
    const bg = pick(r, ['yellow', 'red', 'blue', 'green', 'paper']);
    const ink = bg === 'paper' ? 'ink' : 'paper';
    const zigY = int(r, 150, 250);
    const zigAmp = int(r, 14, 24);
    const zigStep = int(r, 14, 22);
    let zig = `M${int(r, -10, 10)} ${zigY}`;
    for (let x = 0; x < 240; x += zigStep) zig += `l${zigStep / 2} ${-zigAmp}l${zigStep / 2} ${zigAmp}`;
    const s = [html`<rect class="f-${bg}" width="200" height="300"/><path class="s-${ink}" fill="none" stroke-width="5" d="${zig}"/>`];
    const shapes = int(r, 3, 5);
    for (let i = 0; i < shapes; i += 1) {
      const k = int(r, 0, 3);
      const c = pick(r, FILLS);
      const x = int(r, 20, 180);
      const y = int(r, 30, 200);
      if (k === 0) s.push(html`<circle class="f-${c}" cx="${x}" cy="${y}" r="${int(r, 14, 34)}"/>`);
      else if (k === 1) s.push(html`<polygon class="f-${c}" points="${x},${y} ${x + int(r, 30, 60)},${y + int(r, 20, 50)} ${x - int(r, 10, 30)},${y + int(r, 40, 70)}"/>`);
      else if (k === 2) s.push(html`<rect class="f-${c}" x="${x}" y="${y}" width="${int(r, 16, 40)}" height="${int(r, 16, 40)}" transform="rotate(${int(r, 0, 45)} ${x} ${y})"/>`);
      else s.push(html`<path class="f-${c}" d="M${x} ${y}h${int(r, 30, 50)}a${int(r, 12, 25)} ${int(r, 12, 25)} 0 0 1 -${int(r, 30, 50)} 0z"/>`);
    }
    s.push(html`<circle class="f-${pick(r, FILLS)}" cx="${int(r, 150, 180)}" cy="${int(r, 250, 275)}" r="${int(r, 6, 12)}"/>`);
    return html`${s}`;
  },
  clothbound(r) {
    let lines = '';
    for (let y = 6; y < 300; y += 12) lines = html`${lines}${html`<path class="s-paper" d="M0 ${y}H200"/>`}`;
    return html`${[html`<rect class="f-${pick(r, ['red', 'blue', 'green', 'ink'])}" width="200" height="300"/>`,
      html`<g opacity=".16" fill="none" stroke-width="1">${lines}</g>`,
      html`<rect class="s-yellow" x="22" y="22" width="156" height="256" fill="none" stroke-width="2"/>`,
      html`<rect class="f-yellow" x="${int(r, 60, 80)}" y="${int(r, 200, 220)}" width="80" height="8"/>`]}`;
  },
  poster(r) {
    return html`${[html`<rect class="f-${pick(r, ['ink', 'red', 'blue'])}" width="200" height="300"/>`,
      html`<circle class="f-${pick(r, ['yellow', 'paper'])}" cx="${int(r, 100, 120)}" cy="${int(r, 120, 160)}" r="${int(r, 52, 70)}"/>`,
      html`<rect class="f-yellow" x="${int(r, 140, 160)}" y="0" width="14" height="300"/>`,
      html`<rect class="f-paper" x="0" y="${int(r, 220, 240)}" width="200" height="${int(r, 40, 60)}"/>`,
      html`<rect class="f-yellow" x="0" y="${int(r, 200, 215)}" width="200" height="8"/>`]}`;
  },
  aurora(r) {
    const e = (c, o) => html`<ellipse class="f-${c}" cx="${int(r, 40, 160)}" cy="${int(r, 60, 240)}" rx="${int(r, 70, 120)}" ry="${int(r, 40, 80)}" opacity="${o}"/>`;
    return html`${[html`<rect class="f-ink" width="200" height="300"/>`,
      e(pick(r, ['blue', 'green']), '.6'),
      e(pick(r, ['blue', 'red']), '.45'),
      e(pick(r, ['green', 'yellow']), '.35'),
      e('red', '.3')]}`;
  },
  vista(r) {
    return html`${[html`<rect class="f-${pick(r, ['blue', 'muted'])}" width="200" height="300"/>`,
      html`<rect class="f-blue" width="200" height="120" opacity=".5"/>`,
      html`<circle class="f-yellow" cx="${int(r, 120, 150)}" cy="${int(r, 120, 150)}" r="${int(r, 22, 34)}"/>`,
      html`<path class="f-green" d="M0 ${int(r, 170, 190)}Q60 ${int(r, 130, 150)} 120 ${int(r, 175, 195)}T200 ${int(r, 160, 180)}V300H0Z"/>`,
      html`<path class="f-ink" d="M0 ${int(r, 230, 250)}Q80 ${int(r, 200, 215)} 200 ${int(r, 235, 255)}V300H0Z"/>`]}`;
  },
  marbled(r) {
    const cols = ['red', 'blue', 'yellow', 'green', 'ink', 'muted'];
    const s = [html`<rect class="f-paper" width="200" height="300"/>`];
    for (let i = 0; i < 6; i += 1) {
      const y = 14 + i * 46 + int(r, -6, 6);
      const a = int(r, 8, 20);
      s.push(html`<path class="f-${pick(r, cols)}" opacity=".8" d="M0 ${y}C50 ${y - a} 100 ${y + a} 150 ${y}S200 ${y - a} 200 ${y}V${y + 52}C150 ${y + 52 + a} 50 ${y + 52 - a} 0 ${y + 52}Z"/>`);
    }
    return html`${s}`;
  },
  paperback(r) {
    return html`${[html`<rect class="f-paper" width="200" height="300"/>`,
      html`<rect class="f-${pick(r, ['red', 'blue', 'green', 'yellow'])}" width="200" height="${int(r, 70, 96)}"/>`,
      html`<rect class="f-${pick(r, ['red', 'blue', 'green', 'yellow'])}" y="${int(r, 250, 262)}" width="200" height="50"/>`,
      html`<rect class="f-ink" y="${int(r, 130, 150)}" width="200" height="${int(r, 10, 18)}"/>`,
      html`<circle class="f-${pick(r, ['red', 'blue', 'green', 'ink'])}" cx="160" cy="${int(r, 200, 220)}" r="${int(r, 14, 22)}"/>`]}`;
  },
};

// Liefert das Cover-Markup für einen Stil. "typografisch": Titel, Autor und ein Streifen aus Bauhaus-Formen.
// Der Streifen kommt aus dem CSS (data-accent), damit große Bestände kein Element mehr je Cover brauchen.
export function coverPlaceholderHtml({ style = 'typografisch', id = '', title = '', author = '', accent } = {}) {
  const safeId = String(id ?? '');
  const safeTitle = String(title || 'Buch');
  const safeAuthor = String(author || 'Ohne Autor');
  const acc = accent || accentForId(safeId);
  const key = `${style}|${safeId}|${safeTitle}|${safeAuthor}|${acc}`;
  const cached = memo.get(key);
  if (cached) return cached;

  let markup;
  if (style === 'typografisch' || !ART[style]) {
    markup = html`<div class="cover-fallback" data-accent="${acc}"><span class="cover-fallback-title">${safeTitle}</span><span class="cover-fallback-author">${safeAuthor}</span></div>`;
  } else {
    const r = rng(hash(`${safeId}|${safeTitle}`));
    const inner = ART[style](r);
    markup = html`<div class="cover-ph cover-ph--${style}"><svg class="cover-ph-art" viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">${inner}</svg><div class="cover-ph-label"><span class="cover-ph-title">${safeTitle}</span><span class="cover-ph-author">${safeAuthor}</span></div></div>`;
  }
  if (memo.size >= MEMO_LIMIT) memo.clear();
  memo.set(key, markup);
  return markup;
}
