// Tierliste: gelesene Bücher nach Wertung in 6 Ranks, anpassbare Namen, PNG-Export per Canvas.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { confirmDialog } from './ui.js';
import { booksText } from './stats-format.js';

const DEFAULT_NAMES = ['Abgebrochen', '0 bis 1 ★', '1 bis 2 ★', '2 bis 3 ★', '3 bis 4 ★', '4 bis 5 ★'];
const COLORS = ['#6b6b6b', '#d62828', '#f77f00', '#fcbf49', '#7cb518', '#1d9a6c'];
const ORDER = [5, 4, 3, 2, 1, 0]; // Anzeige: beste Bücher oben, abgebrochen unten
const STORAGE_KEY = 'bibliothek-tierlist-names';

function loadNames(saved) {
  if (saved && Array.isArray(saved.names) && saved.names.length === 6) {
    return saved.names.map((n, i) => String(n || DEFAULT_NAMES[i]));
  }
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (Array.isArray(arr) && arr.length === 6) return arr.map((s, i) => String(s || DEFAULT_NAMES[i]));
  } catch { /* ignorieren */ }
  return [...DEFAULT_NAMES];
}

// Rating ist intern 2..10 (halbe Sterne). Tier 0 = abgebrochen, 1..5 = Sternebereiche.
export function buildTiers(books, saved = null) {
  const tiers = Array.from({ length: 6 }, () => []);
  let unrated = 0;
  for (const b of books || []) {
    if (b.status === 'abandoned') {
      tiers[0].push(b);
    } else if (b.status === 'read') {
      if (!b.rating) { unrated += 1; continue; }
      const stars = b.rating / 2;
      tiers[Math.min(5, Math.max(1, Math.ceil(stars)))].push(b);
    }
  }
  for (const t of tiers) t.sort((a, b) => (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title, 'de'));
  if (!saved || !Array.isArray(saved.layout)) return { tiers: [...tiers, []], unrated };
  const eligible = new Map(tiers.flat().map((b) => [b.id, b]));
  const placed = new Set();
  const merged = Array.from({ length: 7 }, () => []);
  for (const id of saved.removed || []) {
    if (eligible.has(id) && !placed.has(id)) {
      merged[6].push(eligible.get(id));
      placed.add(id);
    }
  }
  saved.layout.slice(0, 6).forEach((ids, i) => {
    for (const id of ids || []) {
      if (eligible.has(id) && !placed.has(id)) {
        merged[i].push(eligible.get(id));
        placed.add(id);
      }
    }
  });
  tiers.forEach((list, i) => {
    for (const b of list) if (!placed.has(b.id)) merged[i].push(b);
  });
  return { tiers: merged, unrated };
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapText(ctx, text, maxWidth, maxLines) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, -1)}…`;
  }
  return lines;
}

export async function renderTierlistPng(tiers, names, year) {
  const W = 2000;
  const LABEL_W = 220;
  const CW = 180;
  const CH = 270;
  const GAP = 6;
  const PAD = 6;
  const perRow = Math.floor((W - LABEL_W - PAD) / (CW + GAP));
  const rowHeights = tiers.slice(0, 6).map((t) => Math.max(1, Math.ceil(t.length / perRow)) * (CH + GAP) + PAD * 2);
  const HEAD = 90;
  const H = HEAD + rowHeights.reduce((a, b) => a + b, 0);

  const allBooks = tiers.slice(0, 6).flat();
  const imgs = new Map();
  await Promise.all(allBooks.map(async (b) => {
    if (b.has_cover) imgs.set(b.id, await loadImage(api.coverUrl(b, true)));
  }));

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fff';
  ctx.font = `800 40px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.fillText(year ? `LESEJAHR ${year}` : 'MEINE TIERLISTE', 24, 45);
  ctx.font = `500 20px ${FONT}`;
  ctx.fillStyle = '#aaa';
  ctx.textAlign = 'right';
  ctx.fillText(booksText(allBooks.length), W - 24, 45);
  ctx.textAlign = 'left';

  let y = HEAD;
  ORDER.forEach((i) => {
    const list = tiers[i];
    const h = rowHeights[i];
    ctx.fillStyle = COLORS[i];
    ctx.fillRect(0, y, LABEL_W, h);
    ctx.fillStyle = i === 3 ? '#111' : '#fff';
    ctx.font = `800 28px ${FONT}`;
    ctx.textAlign = 'center';
    const lines = wrapText(ctx, names[i], LABEL_W - 24, 4);
    const lh = 34;
    lines.forEach((ln, k) => ctx.fillText(ln, LABEL_W / 2, y + h / 2 - ((lines.length - 1) * lh) / 2 + k * lh));
    ctx.textAlign = 'left';
    ctx.fillStyle = '#1e1e1e';
    ctx.fillRect(LABEL_W, y, W - LABEL_W, h);
    list.forEach((b, k) => {
      const x = LABEL_W + PAD + (k % perRow) * (CW + GAP);
      const cy = y + PAD + Math.floor(k / perRow) * (CH + GAP);
      const img = imgs.get(b.id);
      if (img) {
        // Zuschneiden statt Stauchen (wie object-fit: cover)
        const scale = Math.max(CW / img.naturalWidth, CH / img.naturalHeight);
        const sw = CW / scale;
        const sh = CH / scale;
        ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, cy, CW, CH);
      } else {
        ctx.fillStyle = COLORS[i];
        ctx.fillRect(x, cy, CW, CH);
        ctx.fillStyle = '#fff';
        ctx.font = `700 13px ${FONT}`;
        wrapText(ctx, b.title, CW - 10, 7).forEach((ln, n) => ctx.fillText(ln, x + 5, cy + 16 + n * 16));
      }
    });
    ctx.fillStyle = '#111';
    ctx.fillRect(0, y + h - 2, W, 2);
    y += h;
  });

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

// Eingebettetes, dauerhaft gespeichertes Tierlisten-Board (Entdecken-Tab).
function bookYear(b) {
  const d = b.finished_at || b.started_at || b.added_at || '';
  return Number(String(d).slice(0, 4)) || 0;
}

export async function mountTierlist(container, allBooks, year) {
  const books = (allBooks || []).filter((b) => bookYear(b) === year);
  let saved = null;
  try { saved = await api.getTierlist(year); } catch { /* ohne Speicherstand starten */ }
  const { tiers, unrated } = buildTiers(books, saved);
  const names = loadNames(saved);
  const initial = buildTiers(books).tiers;
  let selected = null;
  let timer = null;
  let status = 'Gespeichert';

  render(container, html`
    <div class="panel-head">
      <h2 class="shelf-title">Tierliste ${year}</h2>
      <span class="meta-label" id="tier-status" role="status">Gespeichert</span>
    </div>
    <p class="meta-label">Bücher ziehen oder antippen, dann Ziel-Buch oder Rank antippen. Entfernte Bücher unten ablegen.</p>
    <div class="tier-board">
      ${ORDER.map((i) => [i, names[i]]).map(([i, n]) => html`
        <div class="tier-row">
          <div class="tier-label" data-vars="--tier:${COLORS[i]};--tier-ink:${i === 3 ? '#111' : '#fff'}">
            <input class="tier-name" maxlength="30" value="${n}" aria-label="Name von Rank ${i + 1}" />
          </div>
          <div class="tier-drop" data-tier="${i}"></div>
        </div>`)}
      <div class="tier-row tier-row--removed">
        <div class="tier-label"><span class="tier-name">Entfernt</span></div>
        <div class="tier-drop" data-tier="6"></div>
      </div>
    </div>
    ${unrated ? html`<p class="meta-label">${unrated} gelesene ohne Wertung nicht enthalten</p>` : ''}
    <div class="form-actions">
      <button type="button" class="btn btn--outline" id="tier-reset">Automatisch sortieren</button>
      <button type="button" class="btn" id="tier-go">PNG erstellen</button>
    </div>
    <div id="tier-preview"></div>`);

  const inputs = [0, 1, 2, 3, 4, 5].map((i) => container.querySelector(`.tier-drop[data-tier="${i}"]`).closest('.tier-row').querySelector('input.tier-name'));
  const zones = [...container.querySelectorAll('.tier-drop')];
  const statusEl = container.querySelector('#tier-status');
  const currentNames = () => inputs.map((inp, i) => inp.value.trim() || DEFAULT_NAMES[i]);

  const save = () => {
    status = 'Speichert …';
    statusEl.textContent = status;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        await api.saveTierlist({ year, names: currentNames(), layout: tiers.slice(0, 6).map((t) => t.map((b) => b.id)), removed: tiers[6].map((b) => b.id) });
        statusEl.textContent = 'Gespeichert';
      } catch {
        statusEl.textContent = 'Speichern fehlgeschlagen';
      }
    }, 500);
  };

  const draw = () => {
    zones.forEach((z) => {
      render(z, html`${tiers[Number(z.dataset.tier)].map((b) => html`
        <button type="button" class="tier-book${selected === b.id ? ' is-selected' : ''}" draggable="true" data-id="${b.id}" title="${b.title}">
          ${b.has_cover ? html`<img src="${api.coverUrl(b, true)}" alt="${b.title}" width="120" height="180" loading="lazy" draggable="false" />` : html`<span>${b.title}</span>`}
        </button>`)}`);
    });
  };
  // Verschiebt Buch `id` in Rank `to`, vor dem Buch `beforeId` (oder ans Ende).
  const move = (id, to, beforeId = null) => {
    if (id === beforeId) return;
    let book = null;
    tiers.forEach((t) => {
      const k = t.findIndex((b) => b.id === id);
      if (k >= 0) [book] = t.splice(k, 1);
    });
    if (!book) return;
    const at = beforeId ? tiers[to].findIndex((b) => b.id === beforeId) : -1;
    if (at >= 0) tiers[to].splice(at, 0, book); else tiers[to].push(book);
    selected = null;
    draw();
    save();
  };
  draw();

  zones.forEach((z) => {
    const to = Number(z.dataset.tier);
    z.addEventListener('click', (e) => {
      const btn = e.target.closest('.tier-book');
      if (btn && !selected) {
        selected = btn.dataset.id;
        draw();
      } else if (btn && selected === btn.dataset.id) {
        selected = null;
        draw();
      } else if (selected) {
        move(selected, to, btn ? btn.dataset.id : null);
      }
    });
    z.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('is-over'); });
    z.addEventListener('dragleave', () => z.classList.remove('is-over'));
    z.addEventListener('drop', (e) => {
      e.preventDefault();
      z.classList.remove('is-over');
      const id = e.dataTransfer.getData('text/plain');
      const target = e.target.closest('.tier-book');
      if (id) move(id, to, target ? target.dataset.id : null);
    });
    z.addEventListener('dragstart', (e) => {
      const btn = e.target.closest('.tier-book');
      if (btn) e.dataTransfer.setData('text/plain', btn.dataset.id);
    });
  });

  inputs.forEach((inp) => inp.addEventListener('input', save));
  container.querySelector('#tier-reset').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Reihenfolge zurücksetzen',
      message: 'Eigene Reihenfolge verwerfen und automatisch sortieren? Die Namen bleiben erhalten.',
      confirmLabel: 'Zurücksetzen',
      danger: true,
    });
    if (!ok) return;
    initial.forEach((t, i) => { tiers[i] = [...t]; });
    selected = null;
    draw();
    save();
  });
  container.querySelector('#tier-go').addEventListener('click', async (e) => {
    const go = e.currentTarget;
    go.disabled = true;
    go.textContent = 'Erstelle …';
    const prev = container.querySelector('#tier-preview');
    try {
      const blob = await renderTierlistPng(tiers.slice(0, 6), currentNames(), year);
      if (!blob) throw new Error('PNG konnte nicht erzeugt werden.');
      const url = URL.createObjectURL(blob);
      render(prev, html`
        <img class="u-img-fit" src="${url}" alt="Tierliste ${year}" />
        <a class="btn" id="tier-dl" href="${url}" download="tierliste-${year}.png">Herunterladen</a>`);
      prev.scrollIntoView({ behavior: 'smooth', block: 'start' });
      prev.querySelector('#tier-dl').click();
    } catch (err) {
      render(prev, html`<p class="meta-label" role="alert">Fehler: ${err.message || err}</p>`);
    } finally {
      go.disabled = false;
      go.textContent = 'PNG erstellen';
    }
  });
}
