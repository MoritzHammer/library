// Tierliste: gelesene Bücher nach Wertung in 6 Ranks, anpassbare Namen, PNG-Export per Canvas.

import { api } from './api.js';
import { openModal, esc } from './ui.js';

const DEFAULT_NAMES = ['Abgebrochen', '0 bis 1 ★', '1 bis 2 ★', '2 bis 3 ★', '3 bis 4 ★', '4 bis 5 ★'];
const COLORS = ['#6b6b6b', '#d62828', '#f77f00', '#fcbf49', '#7cb518', '#1d9a6c'];
const STORAGE_KEY = 'bibliothek-tierlist-names';

function loadNames() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (Array.isArray(arr) && arr.length === 6) return arr.map((s, i) => String(s || DEFAULT_NAMES[i]));
  } catch { /* ignorieren */ }
  return [...DEFAULT_NAMES];
}

// Rating ist intern 2..10 (halbe Sterne). Tier 0 = abgebrochen, 1..5 = Sternebereiche.
export function buildTiers(books) {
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
  return { tiers, unrated };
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

export async function renderTierlistPng(tiers, names) {
  const W = 1400;
  const LABEL_W = 220;
  const CW = 90;
  const CH = 135;
  const GAP = 6;
  const PAD = 6;
  const perRow = Math.floor((W - LABEL_W - PAD) / (CW + GAP));
  const rowHeights = tiers.map((t) => Math.max(1, Math.ceil(t.length / perRow)) * (CH + GAP) + PAD * 2);
  const HEAD = 90;
  const H = HEAD + rowHeights.reduce((a, b) => a + b, 0);

  const allBooks = tiers.flat();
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
  ctx.fillText('MEINE TIERLISTE', 24, 45);
  ctx.font = `500 20px ${FONT}`;
  ctx.fillStyle = '#aaa';
  ctx.textAlign = 'right';
  ctx.fillText(`${allBooks.length} Bücher`, W - 24, 45);
  ctx.textAlign = 'left';

  let y = HEAD;
  tiers.forEach((list, i) => {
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
        ctx.drawImage(img, x, cy, CW, CH);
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

export function openTierlistModal(books) {
  const { tiers, unrated } = buildTiers(books);
  const names = loadNames();
  let selected = null;
  openModal('Tierliste', (body) => {
    body.innerHTML = `
      <form id="tier-form" class="stack">
        <p class="meta-label">Bücher ziehen oder antippen, dann Rank antippen</p>
        <div class="tier-board">
          ${names.map((n, i) => `
            <div class="tier-row">
              <div class="tier-label" style="background:${COLORS[i]};color:${i === 3 ? '#111' : '#fff'}">
                <input class="tier-name" id="tier-name-${i}" maxlength="30" value="${esc(n)}" aria-label="Name von Rank ${i + 1}" />
              </div>
              <div class="tier-drop" data-tier="${i}"></div>
            </div>`).join('')}
        </div>
        ${unrated ? `<p class="meta-label">${unrated} gelesene ohne Wertung nicht enthalten</p>` : ''}
        <div id="tier-preview"></div>
        <div class="form-actions">
          <button type="button" class="btn btn--outline" id="tier-reset">Zurücksetzen</button>
          <button type="submit" class="btn" id="tier-go">PNG erstellen</button>
        </div>
      </form>`;
    const inputs = [...body.querySelectorAll('input.tier-name')];
    const zones = [...body.querySelectorAll('.tier-drop')];
    const initial = tiers.map((t) => [...t]);

    const draw = () => {
      zones.forEach((z, i) => {
        z.innerHTML = tiers[i].map((b) => `
          <button type="button" class="tier-book${selected === b.id ? ' is-selected' : ''}" draggable="true" data-id="${esc(b.id)}" title="${esc(b.title)}">
            ${b.has_cover ? `<img src="${api.coverUrl(b, true)}" alt="${esc(b.title)}" width="60" height="90" loading="lazy" draggable="false" />` : `<span>${esc(b.title)}</span>`}
          </button>`).join('');
      });
    };
    const move = (id, to) => {
      let book = null;
      tiers.forEach((t) => {
        const k = t.findIndex((b) => b.id === id);
        if (k >= 0) [book] = t.splice(k, 1);
      });
      if (book) tiers[to].push(book);
      selected = null;
      draw();
    };
    draw();

    zones.forEach((z) => {
      const to = Number(z.dataset.tier);
      z.addEventListener('click', (e) => {
        const btn = e.target.closest('.tier-book');
        if (btn) {
          selected = selected === btn.dataset.id ? null : btn.dataset.id;
          draw();
        } else if (selected) {
          move(selected, to);
        }
      });
      z.addEventListener('dragover', (e) => { e.preventDefault(); z.classList.add('is-over'); });
      z.addEventListener('dragleave', () => z.classList.remove('is-over'));
      z.addEventListener('drop', (e) => {
        e.preventDefault();
        z.classList.remove('is-over');
        const id = e.dataTransfer.getData('text/plain');
        if (id) move(id, to);
      });
      z.addEventListener('dragstart', (e) => {
        const btn = e.target.closest('.tier-book');
        if (btn) e.dataTransfer.setData('text/plain', btn.dataset.id);
      });
    });

    body.querySelector('#tier-reset').addEventListener('click', () => {
      inputs.forEach((inp, i) => { inp.value = DEFAULT_NAMES[i]; });
      initial.forEach((t, i) => { tiers[i] = [...t]; });
      selected = null;
      draw();
    });
    body.querySelector('#tier-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const go = body.querySelector('#tier-go');
      const chosen = inputs.map((inp, i) => inp.value.trim() || DEFAULT_NAMES[i]);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(chosen));
      go.disabled = true;
      go.textContent = 'Erstelle …';
      const blob = await renderTierlistPng(tiers, chosen);
      go.disabled = false;
      go.textContent = 'PNG erstellen';
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      body.querySelector('#tier-preview').innerHTML = `
        <img src="${url}" alt="Tierliste" style="width:100%;height:auto" />
        <a class="btn" href="${url}" download="tierliste.png">Herunterladen</a>`;
    });
  }, { wide: true });
}
