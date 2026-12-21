// Eigene farbige Tags: Chips, Farbpalette und Verwaltungsdialog. Tags gehören dem Nutzer.
// Die Palette steckt nur hier; der Server erzwingt lediglich das Format #RRGGBB.

import { api } from './api.js';
import { confirmDialog, esc, openModal, closeModal, toast } from './ui.js';
import { refreshSidebar } from './sidebar.js';

export const TAG_PALETTE = [
  '#b3261e', '#c2410c', '#a16207', '#3f7d20', '#0f766e',
  '#1d4ed8', '#4338ca', '#7e22ce', '#be185d', '#475569',
];

const FALLBACK_COLOR = '#475569';
const HEX_RE = /^#[0-9a-f]{6}$/i;

export function safeTagColor(hex) {
  return HEX_RE.test(String(hex || '')) ? String(hex).toLowerCase() : FALLBACK_COLOR;
}

function relativeLuminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Textfarbe mit dem größeren Kontrast (Weiß oder Nahschwarz). Das Maximum liegt immer über 4.5:1.
export function tagTextColor(hex) {
  const lum = relativeLuminance(safeTagColor(hex));
  const onWhite = 1.05 / (lum + 0.05);
  const onBlack = (lum + 0.05) / 0.05;
  return onWhite >= onBlack ? '#ffffff' : '#111111';
}

// Chip mit Hintergrund in der Tag-Farbe. `extra` für data-Attribute oder Button-Markup.
export function tagChipHtml(tag, { tag: el = 'span', extra = '', after = '' } = {}) {
  const bg = safeTagColor(tag.color);
  const fg = tagTextColor(bg);
  const style = `--tag-bg:${bg};--tag-fg:${fg}`;
  if (el === 'button') {
    return `<button type="button" class="tag-chip" style="${style}" ${extra}>${esc(tag.name)}${after}</button>`;
  }
  return `<span class="tag-chip" style="${style}" ${extra}>${esc(tag.name)}${after}</span>`;
}

export function tagPaletteHtml(label, selected) {
  const sel = safeTagColor(selected);
  return `<div class="tag-palette" role="radiogroup" aria-label="Farbe für ${esc(label)}">
    ${TAG_PALETTE.map((c) => `<button type="button" class="tag-swatch" role="radio" data-tag-color="${c}"
      style="--sw:${c}" aria-checked="${c === sel ? 'true' : 'false'}" aria-label="Farbe ${c}" title="${c}"></button>`).join('')}
    <label class="tag-swatch tag-swatch--free" title="Freie Farbwahl">
      <span class="sr-only">Freie Farbwahl für ${esc(label)}</span>
      <input type="color" class="tag-color-free" data-tag-free value="${sel}" aria-label="Freie Farbwahl für ${esc(label)}" />
    </label>
  </div>`;
}

// Verwaltungsdialog: anlegen, umbenennen, Farbe ändern, löschen. Klick auf einen Tag filtert die Bücher.
export function openTagsModal({ state, onFilter, onChanged }) {
  openModal('Tags verwalten', (body) => {
    let newColor = TAG_PALETTE[0];
    let busy = false;

    const draw = () => {
      const tags = state.tags || [];
      body.innerHTML = `
        <form id="tag-create-form" class="form-grid" style="margin-bottom:12px;">
          <div class="field">
            <label for="tag-new-name">Neuer Tag</label>
            <input id="tag-new-name" class="input" placeholder="z. B. Urlaubslektüre" maxlength="40" required />
          </div>
          <div class="field">
            <span class="meta-label">Farbe</span>
            ${tagPaletteHtml('neuen Tag', newColor)}
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button type="submit" class="btn btn--primary" title="Tag anlegen">Tag anlegen</button>
          </div>
        </form>
        <p class="body-copy">Tags sind nur für dich sichtbar. Ein Klick auf einen Tag zeigt seine Bücher.</p>
        ${tags.length ? `
          <ul class="tag-manage-list" id="tag-manage-list" style="list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:12px;">
            ${tags.map((t) => `
              <li class="tag-manage-row" data-tag-id="${esc(t.id)}" style="display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;">
                ${tagChipHtml(t, { tag: 'button', extra: `data-tag-open="${esc(t.id)}" title="Bücher mit „${esc(t.name)}“ anzeigen"` })}
                <span class="meta-label">${t.book_count} ${t.book_count === 1 ? 'Buch' : 'Bücher'}</span>
                <input class="input tag-name-input" value="${esc(t.name)}" maxlength="40" aria-label="Name von ${esc(t.name)}" data-tag-rename="${esc(t.id)}" style="max-width:220px;" />
                ${tagPaletteHtml(t.name, t.color).replace('data-tag-free', `data-tag-free-for="${esc(t.id)}" data-tag-free`)}
                <button type="button" class="btn btn--danger btn--sm" data-tag-delete="${esc(t.id)}" title="Tag „${esc(t.name)}“ löschen">Löschen</button>
              </li>`).join('')}
          </ul>` : '<p class="meta-label">Noch keine Tags angelegt.</p>'}`;
    };

    const reload = async () => {
      state.tags = await api.listTags();
      refreshSidebar();
      await onChanged?.();
      draw();
    };

    const run = async (fn) => {
      if (busy) return;
      busy = true;
      try {
        await fn();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        busy = false;
      }
    };

    body.addEventListener('click', (e) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      const sw = t.closest('[data-tag-color]');
      if (sw) {
        const row = sw.closest('[data-tag-id]');
        if (!row) {
          // Palette des Anlegeformulars
          newColor = sw.dataset.tagColor;
          body.querySelectorAll('#tag-create-form [data-tag-color]').forEach((b) => {
            b.setAttribute('aria-checked', String(b.dataset.tagColor === newColor));
          });
          return;
        }
        run(async () => {
          await api.updateTag(row.dataset.tagId, { color: sw.dataset.tagColor });
          await reload();
        });
        return;
      }
      const open = t.closest('[data-tag-open]');
      if (open) {
        closeModal(false);
        onFilter?.(open.dataset.tagOpen);
        return;
      }
      const del = t.closest('[data-tag-delete]');
      if (del) {
        const tag = (state.tags || []).find((x) => x.id === del.dataset.tagDelete);
        if (!tag) return;
        const msg = tag.book_count
          ? `Tag „${tag.name}“ löschen? Er wird von ${tag.book_count} ${tag.book_count === 1 ? 'Buch' : 'Büchern'} entfernt.`
          : `Tag „${tag.name}“ löschen?`;
        run(async () => {
          const ok = await confirmDialog({
            title: 'Tag löschen',
            message: msg,
            confirmLabel: 'Tag löschen',
            danger: true,
          });
          if (!ok) return;
          await api.deleteTag(tag.id);
          await reload();
        });
      }
    });

    body.addEventListener('change', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement)) return;
      if (t.matches('[data-tag-free]') && !t.dataset.tagFreeFor) {
        // Freie Farbe fürs Anlegeformular
        newColor = safeTagColor(t.value);
      } else if (t.matches('[data-tag-free]') && t.dataset.tagFreeFor) {
        const color = t.value;
        run(async () => {
          await api.updateTag(t.dataset.tagFreeFor, { color });
          await reload();
        });
      } else if (t.matches('[data-tag-rename]')) {
        const name = t.value.trim();
        const tag = (state.tags || []).find((x) => x.id === t.dataset.tagRename);
        if (!tag || name === tag.name) return;
        run(async () => {
          await api.updateTag(tag.id, { name });
          await reload();
        });
      }
    });

    body.addEventListener('submit', (e) => {
      if (!(e.target instanceof HTMLFormElement) || e.target.id !== 'tag-create-form') return;
      e.preventDefault();
      const input = body.querySelector('#tag-new-name');
      const name = input?.value.trim() || '';
      if (!name) return;
      run(async () => {
        await api.createTag({ name, color: newColor });
        await reload();
        body.querySelector('#tag-new-name')?.focus();
      });
    });

    draw();
  });
}
