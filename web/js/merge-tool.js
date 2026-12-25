// Einstellungsblock "Bücher zusammenführen": zwei eigene Bücher selbst suchen, wählen und verbinden.
// Links steht das Buch, das bleibt; rechts das Buch, das darin aufgeht und in den Papierkorb kommt.
// Die Automatik "Duplikate erkennen" (modals.js) nutzt denselben Endpunkt.

import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { loadOwnBooks, mountBookPicker } from './book-picker.js';
import { toastRestorable } from './trash-tool.js';
import { $, confirmDialog, toast } from './ui.js';

/** @param {HTMLElement} host @param {{ refreshLibrary: () => Promise<void> }} deps */
export function renderMergeBlock(host, { refreshLibrary }) {
  let books = null;
  let busy = false;
  const picked = { keep: null, drop: null };

  render(host, html`
    <section class="panel settings-panel" id="sec-zusammenfuehren">
      <h2 class="panel-title">Bücher zusammenführen</h2>
      <p class="hint">Zwei Bücher suchen und zu einem machen.</p>
      <div class="merge-grid">
        <div class="pick-slot" data-merge-slot="keep"></div>
        <div class="pick-slot" data-merge-slot="drop"></div>
      </div>
      <p class="hint" data-merge-note hidden>Dateien, Zitate, Regale, Tags und Lesezeiten wandern mit. Bei Unterschieden gelten die Angaben des behaltenen Buchs.</p>
      <div class="form-actions">
        <button type="button" class="btn btn--outline btn--sm" data-merge-swap title="Behaltenes und anderes Buch vertauschen" disabled>Tauschen</button>
        <button type="button" class="btn btn--primary btn--sm" data-merge-run title="Beide Bücher zusammenführen" disabled>Zusammenführen</button>
      </div>
    </section>`);

  const swapBtn = $('[data-merge-swap]', host);
  const runBtn = $('[data-merge-run]', host);
  const pickers = {};

  const update = () => {
    const both = Boolean(picked.keep && picked.drop);
    swapBtn.disabled = !both || busy;
    runBtn.disabled = !both || busy;
    $('[data-merge-note]', host).hidden = !both;
    Object.values(pickers).forEach((p) => p.lock(busy));
  };

  const mount = (key, other, label) => mountBookPicker($(`[data-merge-slot="${key}"]`, host), {
    key,
    label,
    getBooks: () => books,
    excludeId: () => picked[other]?.id ?? null,
    onChange: (book) => {
      picked[key] = book;
      update();
      // Die Trefferliste nebenan darf das gerade gewählte Buch nicht mehr anbieten.
      pickers[other].refresh();
      if (book) {
        if (pickers[other].isOpen()) pickers[other].focus();
        else runBtn.focus();
      }
    },
  });
  pickers.keep = mount('keep', 'drop', 'Dieses Buch behalten');
  pickers.drop = mount('drop', 'keep', 'Mit diesem Buch zusammenführen');

  const showPicked = () => {
    pickers.keep.set(picked.keep);
    pickers.drop.set(picked.drop);
    update();
  };

  const load = async () => {
    try {
      books = await loadOwnBooks();
    } catch (err) {
      books = [];
      toast(err.message, 'error');
    }
    pickers.keep.refresh();
    pickers.drop.refresh();
  };

  swapBtn.addEventListener('click', () => {
    [picked.keep, picked.drop] = [picked.drop, picked.keep];
    showPicked();
  });

  runBtn.addEventListener('click', async () => {
    const { keep, drop } = picked;
    const ok = await confirmDialog({
      title: 'Bücher zusammenführen',
      message: `„${drop.title}“ geht in „${keep.title}“ auf. Im Papierkorb lässt sich das 30 Tage lang rückgängig machen.`,
      confirmLabel: 'Zusammenführen',
    });
    if (!ok || busy) return;
    busy = true;
    update();
    try {
      await api.mergeDuplicates(keep.id, drop.id);
    } catch (err) {
      busy = false;
      update();
      toast(err.message, 'error');
      return;
    }
    busy = false;
    picked.keep = null;
    picked.drop = null;
    books = null;
    showPicked();
    const reload = () => Promise.all([load(), refreshLibrary()]);
    toastRestorable('Bücher zusammengeführt.', drop.id, reload);
    await reload().catch((err) => toast(err.message, 'error'));
  });

  load();
}
