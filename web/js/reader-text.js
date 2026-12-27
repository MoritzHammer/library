// Textansicht des Readers zum Markieren und Notieren (T82).
//
// Der Kapitelinhalt bleibt im sandboxed iframe (ohne Skripte). Für Markierungen liefert der Server
// nur Absätze mit Start-Offset; dieses Modul baut daraus Elemente ausschließlich per
// createElement und textContent. Kein Buch-HTML im App-DOM.
//
// Offsets: Der Server zählt Unicode-Zeichen (Codepunkte). JS-Selektionen liefern UTF-16-Positionen.
// Umrechnung über Range.toString() und Array.from(), damit Emoji als ein Zeichen zählen.

import { html, render } from '/kit/js/dom.js';
import { api, ApiError } from './api.js';

export const HIGHLIGHT_COLORS = [
  { id: 'yellow', label: 'Gelb' },
  { id: 'green', label: 'Grün' },
  { id: 'blue', label: 'Blau' },
  { id: 'pink', label: 'Rosa' },
];

const COLOR_IDS = HIGHLIGHT_COLORS.map((c) => c.id);

function cpLen(s) {
  return Array.from(s).length;
}

function safeColor(c) {
  return COLOR_IDS.includes(c) ? c : 'yellow';
}

/** Absatzinhalt mit Markierungen als DOM-Knoten (nur Text und <mark>). */
export function paragraphFragment(p, marks) {
  const chars = Array.from(p.text);
  const pStart = p.start;
  const pEnd = p.start + chars.length;
  const local = marks
    .filter((m) => m.end > pStart && m.start < pEnd)
    .map((m) => ({
      id: m.id,
      color: m.color,
      s: Math.max(m.start, pStart) - pStart,
      e: Math.min(m.end, pEnd) - pStart,
    }));
  const cuts = new Set([0, chars.length]);
  for (const m of local) {
    cuts.add(m.s);
    cuts.add(m.e);
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const frag = document.createDocumentFragment();
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (a >= b) continue;
    const text = chars.slice(a, b).join('');
    const cover = local.filter((m) => m.s <= a && b <= m.e);
    if (cover.length === 0) {
      frag.append(text);
      continue;
    }
    const mk = document.createElement('mark');
    mk.className = `hl hl-${safeColor(cover[cover.length - 1].color)}`;
    mk.dataset.hl = cover.map((m) => m.id).join(' ');
    mk.textContent = text;
    frag.append(mk);
  }
  return frag;
}

/**
 * Textansicht in `host` mounten. Liefert eine Steuerung:
 *  render(data, { focusId, onChanged }), close(), focus(id), destroy()
 * `onChanged()` wird nach jeder Änderung an Markierungen gerufen (die Seite lädt neu).
 */
export function mountTextView(host, { bookId, fileId, onChanged = () => {} }) {
  render(host, html`
    <article class="reader-text" aria-label="Kapiteltext zum Markieren"></article>
    <div class="hl-bar" hidden role="toolbar" aria-label="Markierung bearbeiten">
      <div class="hl-bar-row" data-part="swatches"></div>
      <div class="hl-bar-row" data-part="actions"></div>
      <div class="hl-bar-row" data-part="note" hidden>
        <input type="text" class="input hl-note-input" maxlength="1500" placeholder="Notiz …" aria-label="Notiz zur Markierung" />
        <button type="button" class="btn btn--primary btn--sm" data-act="save-note" title="Notiz speichern">Speichern</button>
        <button type="button" class="btn btn--outline btn--sm" data-act="back" title="Zurück zu den Farben">Zurück</button>
      </div>
      <p class="hl-bar-msg" role="status" aria-live="polite"></p>
    </div>`);
  const txt = host.querySelector('.reader-text');
  const bar = host.querySelector('.hl-bar');
  const swatchRow = bar.querySelector('[data-part="swatches"]');
  const actionRow = bar.querySelector('[data-part="actions"]');
  const noteRow = bar.querySelector('[data-part="note"]');
  const noteInput = bar.querySelector('.hl-note-input');
  const msg = bar.querySelector('.hl-bar-msg');

  let chapterIdx = null;
  let marks = [];
  let mode = null; // null | 'create' | 'edit' | 'note'
  let sel = null; // { gs, ge, text }
  let editId = null;
  let editColor = null;
  let deleteArmed = false;
  let destroyed = false;

  const markById = (id) => marks.find((m) => m.id === id) || null;

  function say(text) {
    msg.textContent = text || '';
  }

  /** Globale Zeichenposition (Codepunkte) eines DOM-Punkts im Kapiteltext. */
  function globalAt(node, offset) {
    if (!node || !txt.contains(node)) return null;
    if (node === txt) {
      const child = txt.childNodes[offset] || txt.lastChild;
      if (!child) return null;
      if (child === txt.childNodes[offset]) return globalAt(child, 0);
      return globalAt(child, child.childNodes.length);
    }
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const p = el && el.closest ? el.closest('[data-start]') : null;
    if (!p || !txt.contains(p)) return null;
    const r = document.createRange();
    r.selectNodeContents(p);
    r.setEnd(node, offset);
    return Number(p.dataset.start) + cpLen(r.toString());
  }

  function readSelection() {
    const s = window.getSelection();
    if (!s || s.rangeCount === 0 || s.isCollapsed) return null;
    const range = s.getRangeAt(0);
    if (!txt.contains(range.commonAncestorContainer)) return null;
    const gs = globalAt(range.startContainer, range.startOffset);
    const ge = globalAt(range.endContainer, range.endOffset);
    if (gs == null || ge == null || ge <= gs) return null;
    return { gs, ge, text: s.toString() };
  }

  function button(label, { cls = 'btn btn--outline btn--sm', act = '', title = '', extra = '' } = {}) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.dataset.act = act;
    b.title = title || label;
    b.textContent = label;
    if (extra) b.dataset.color = extra;
    return b;
  }

  function fillSwatches(current) {
    swatchRow.textContent = '';
    HIGHLIGHT_COLORS.forEach((c, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `hl-swatch hl-${c.id}`;
      b.dataset.act = 'color';
      b.dataset.color = c.id;
      b.setAttribute('aria-label', `${c.label} markieren`);
      b.title = `${c.label} (Taste ${i + 1})`;
      b.setAttribute('aria-pressed', current === c.id ? 'true' : 'false');
      swatchRow.append(b);
    });
  }

  function fillActions(kind) {
    actionRow.textContent = '';
    if (kind === 'create') {
      actionRow.append(
        button('Notiz', { act: 'note', title: 'Notiz zur Markierung schreiben (Taste N)' }),
        button('Kopieren', { act: 'copy', title: 'Ausgewählten Text kopieren' }),
        button('Schließen', { act: 'close', title: 'Auswahl schließen (Esc)' }),
      );
    } else {
      actionRow.append(
        button('Notiz', { act: 'note', title: 'Notiz bearbeiten' }),
        button('Löschen', { cls: 'btn btn--danger btn--sm', act: 'delete', title: 'Markierung löschen' }),
        button('Schließen', { act: 'close', title: 'Schließen (Esc)' }),
      );
    }
  }

  function openBar(kind) {
    mode = kind;
    bar.hidden = false;
    noteRow.hidden = true;
    actionRow.hidden = false;
    swatchRow.hidden = false;
    deleteArmed = false;
    say('');
    if (kind === 'create') {
      fillSwatches(null);
      fillActions('create');
    } else {
      fillSwatches(editColor);
      fillActions('edit');
    }
  }

  function closeBar({ clearSel = false } = {}) {
    mode = null;
    editId = null;
    sel = mode === null ? sel : sel;
    bar.hidden = true;
    say('');
    if (clearSel) {
      sel = null;
      window.getSelection()?.removeAllRanges();
    }
  }

  function showNote(prefill) {
    noteRow.hidden = false;
    swatchRow.hidden = true;
    actionRow.hidden = true;
    noteInput.value = prefill || '';
    mode = mode === 'edit' ? 'edit-note' : 'note';
    say('');
    noteInput.focus();
  }

  function networkHint(err) {
    if (err instanceof ApiError || err?.status) return err.message;
    if (navigator.onLine === false) return 'Markierungen brauchen eine Verbindung. Bitte versuche es online erneut.';
    return 'Markierung konnte nicht gespeichert werden. Bitte versuche es erneut.';
  }

  async function run(fn) {
    try {
      await fn();
      closeBar({ clearSel: true });
      onChanged();
    } catch (err) {
      say(networkHint(err));
    }
  }

  async function createHighlight(color, note = '') {
    if (!sel) return;
    const payload = {
      file_id: fileId,
      chapter_idx: chapterIdx,
      range_start: sel.gs,
      range_end: sel.ge,
      color,
    };
    if (note && note.trim()) payload.note = note.trim();
    await run(() => api.createReaderHighlight(bookId, payload));
  }

  async function patchMark(payload) {
    if (!editId) return;
    await run(() => api.updateQuote(editId, payload));
  }

  async function deleteMark() {
    if (!editId) return;
    await run(() => api.deleteQuote(editId));
  }

  function openEditFor(id) {
    const m = markById(id);
    if (!m) return;
    editId = id;
    editColor = safeColor(m.color);
    sel = null;
    openBar('edit');
    const first = swatchRow.querySelector('button[aria-pressed="true"]') || swatchRow.querySelector('button');
    first?.focus();
  }

  function onSelectionChange() {
    if (destroyed || host.hidden) return;
    if (mode === 'note' || mode === 'edit-note' || mode === 'edit') return;
    const next = readSelection();
    if (next) {
      sel = next;
      openBar('create');
    } else if (mode === 'create') {
      closeBar();
      sel = null;
    }
  }

  function onBarClick(e) {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'color') {
      if (mode === 'create') createHighlight(b.dataset.color);
      else patchMark({ color: b.dataset.color }).then(() => {});
    } else if (act === 'note') {
      showNote(mode === 'edit' ? markById(editId)?.note || '' : '');
    } else if (act === 'save-note') {
      const note = noteInput.value.trim();
      if (mode === 'note') createHighlight('yellow', note);
      else patchMark({ note });
    } else if (act === 'back') {
      openBar(editId ? 'edit' : 'create');
    } else if (act === 'copy') {
      const text = sel?.text || window.getSelection()?.toString() || '';
      if (!text) return;
      navigator.clipboard?.writeText(text).then(
        () => say('Text kopiert.'),
        () => say('Kopieren ist hier nicht möglich.'),
      );
    } else if (act === 'close') {
      closeBar({ clearSel: true });
    } else if (act === 'delete') {
      if (!deleteArmed) {
        deleteArmed = true;
        b.textContent = 'Wirklich löschen?';
        return;
      }
      deleteMark();
    }
  }

  function onTextClick(e) {
    const mk = e.target.closest('mark[data-hl]');
    if (!mk) return;
    const ids = mk.dataset.hl.split(' ').filter(Boolean);
    const id = ids[ids.length - 1];
    if (id) openEditFor(id);
  }

  function onKey(e) {
    if (destroyed || host.hidden) return;
    if (e.key === 'Escape') {
      if (mode) {
        e.preventDefault();
        closeBar({ clearSel: mode !== 'edit' && mode !== 'edit-note' });
        txt.focus({ preventScroll: true });
      }
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target;
    if (t && ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
    if (mode === 'create' && sel) {
      const idx = Number(e.key) - 1;
      if (Number.isInteger(idx) && idx >= 0 && idx < COLOR_IDS.length) {
        e.preventDefault();
        createHighlight(COLOR_IDS[idx]);
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        showNote('');
      }
    }
  }

  function renderChapter(data, focusId, find = null) {
    chapterIdx = data.index;
    marks = Array.isArray(data.marks) ? data.marks : [];
    txt.textContent = '';
    for (const p of data.paragraphs || []) {
      const el = document.createElement(p.kind === 'h' ? 'h2' : 'p');
      el.className = p.kind === 'h' ? 'rt-h' : (p.kind === 'li' ? 'rt-li' : 'rt-p');
      el.dataset.start = String(p.start);
      el.dataset.len = String(cpLen(p.text));
      el.append(paragraphFragment(p, marks));
      txt.append(el);
    }
    if (!txt.childElementCount) {
      const empty = document.createElement('p');
      empty.className = 'rt-p';
      empty.textContent = 'Dieses Kapitel enthält keinen Text.';
      txt.append(empty);
    }
    if (focusId) focus(focusId);
    else if (find) focusFind(find);
  }

  // Sprungmarke für einen Treffer der Volltextsuche: passender Absatz wird sichtbar hervorgehoben.
  function focusFind({ start }) {
    const paras = [...txt.querySelectorAll('[data-start]')];
    const hit = paras.find((el) => {
      const s = Number(el.dataset.start);
      return start >= s && start < s + Number(el.dataset.len || 0);
    }) || paras.find((el) => Number(el.dataset.start) >= start);
    if (!hit) return false;
    hit.scrollIntoView({ block: 'center', behavior: 'auto' });
    hit.classList.add('ft-found');
    setTimeout(() => hit.classList.remove('ft-found'), 6000);
    return true;
  }

  function focus(id) {
    const mk = txt.querySelector(`mark[data-hl~="${CSS.escape(id)}"]`);
    if (!mk) return false;
    mk.scrollIntoView({ block: 'center', behavior: 'auto' });
    mk.classList.add('hl-flash');
    setTimeout(() => mk.classList.remove('hl-flash'), 1600);
    return true;
  }

  txt.addEventListener('click', onTextClick);
  bar.addEventListener('click', onBarClick);
  document.addEventListener('selectionchange', onSelectionChange);
  document.addEventListener('keydown', onKey);
  noteInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      bar.querySelector('[data-act="save-note"]').click();
    }
  });

  return {
    render(data, { focusId = null, find = null } = {}) {
      closeBar();
      renderChapter(data, focusId, find);
    },
    focus,
    close() {
      closeBar({ clearSel: true });
    },
    get hasMarks() {
      return marks.length > 0;
    },
    destroy() {
      destroyed = true;
      txt.removeEventListener('click', onTextClick);
      bar.removeEventListener('click', onBarClick);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('keydown', onKey);
    },
  };
}

/**
 * Markierungsliste als Bottom-Sheet. `onJump({ chapter_idx, id })` wird mit der gewählten Stelle gerufen.
 * Nicht gefundene Stellen erscheinen, sind aber nicht anspringbar.
 */
export function openHighlightList({ bookId, fileId, chapters = [], onJump, opener = null }) {
  const sheet = document.createElement('div');
  sheet.className = 'hl-sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.setAttribute('aria-label', 'Markierungen');
  render(sheet, html`
    <div class="hl-sheet-card">
      <div class="hl-sheet-head">
        <h2 class="serif-heading">Markierungen</h2>
        <button type="button" class="btn btn--outline btn--sm" data-act="close" title="Schließen (Esc)">Schließen</button>
      </div>
      <label class="meta-label" for="hl-sheet-q">Suchen</label>
      <input type="search" id="hl-sheet-q" class="input" placeholder="Text oder Notiz …" />
      <ul class="hl-sheet-list" aria-live="polite"><li class="meta-label">Lade Markierungen …</li></ul>
    </div>`);
  document.body.append(sheet);
  const list = sheet.querySelector('.hl-sheet-list');
  const search = sheet.querySelector('#hl-sheet-q');
  const titleOf = (idx) => chapters.find((c) => c.index === idx)?.title || `Kapitel ${idx + 1}`;
  let items = [];

  function close() {
    document.removeEventListener('keydown', onKey);
    sheet.remove();
    opener?.focus?.();
  }
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  }
  function draw() {
    const q = search.value.trim().toLowerCase();
    const shown = items.filter((it) => !q
      || it.quote_text.toLowerCase().includes(q)
      || (it.note || '').toLowerCase().includes(q));
    list.textContent = '';
    if (!shown.length) {
      const li = document.createElement('li');
      li.className = 'meta-label';
      li.textContent = items.length ? 'Keine Treffer.' : 'Noch keine Markierungen in diesem Buch.';
      list.append(li);
      return;
    }
    for (const it of shown) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hl-sheet-item';
      btn.disabled = !it.found;
      btn.dataset.id = it.id;
      const dot = document.createElement('span');
      dot.className = `hl-dot hl-${safeColor(it.color)}`;
      dot.setAttribute('aria-hidden', 'true');
      const body = document.createElement('span');
      body.className = 'hl-sheet-text';
      const head = document.createElement('span');
      head.className = 'meta-label';
      head.textContent = it.found ? titleOf(it.chapter_idx) : `${titleOf(it.chapter_idx)} · Stelle nicht gefunden`;
      const quote = document.createElement('span');
      quote.className = 'hl-sheet-quote';
      quote.textContent = `„${it.quote_text}“`;
      body.append(head, quote);
      if (it.note) {
        const note = document.createElement('span');
        note.className = 'hl-sheet-note';
        note.textContent = it.note;
        body.append(note);
      }
      btn.append(dot, body);
      li.append(btn);
      list.append(li);
    }
  }

  list.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-id]');
    if (!b || b.disabled) return;
    const it = items.find((x) => x.id === b.dataset.id);
    close();
    onJump?.({ chapter_idx: it.chapter_idx, id: it.id });
  });
  sheet.addEventListener('click', (e) => {
    if (e.target === sheet || e.target.closest('[data-act="close"]')) close();
  });
  search.addEventListener('input', draw);
  document.addEventListener('keydown', onKey);
  search.focus();

  api.readerHighlights(bookId, fileId).then((rows) => {
    items = rows.slice().sort((a, b) => (a.chapter_idx - b.chapter_idx) || ((a.start ?? 0) - (b.start ?? 0)));
    draw();
  }).catch((err) => {
    list.textContent = '';
    const li = document.createElement('li');
    li.className = 'alert-box';
    li.textContent = networkHintList(err);
    list.append(li);
  });

  return { close };
}

function networkHintList(err) {
  if (navigator.onLine === false) return 'Markierungen sind offline nicht verfügbar.';
  return err?.message || 'Markierungen konnten nicht geladen werden.';
}
