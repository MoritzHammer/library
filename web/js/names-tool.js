// Einstellungsblock "Namen aufräumen": Autoren, Genres und Reihen umbenennen oder zusammenlegen.
// Ähnliche Schreibweisen schlägt der Server vor; eigene Auswahl geht über die Liste darunter.

import { api } from './api.js';
import { fold } from './book-picker.js';
import { toolBlock } from './tool-block.js';
import { $, confirmDialog, esc, toast } from './ui.js';

const MAX_ROWS = 40;
const KINDS = [
  { key: 'author', label: 'Autoren', one: 'Autor' },
  { key: 'genre', label: 'Genres', one: 'Genre' },
  { key: 'series', label: 'Reihen', one: 'Reihe' },
];
const bookCount = (n) => (n === 1 ? '1 Buch' : `${n} Bücher`);

export function renderNamesBlock(host, { refreshLibrary }) {
  toolBlock(host, {
    id: 'sec-namen',
    title: 'Autoren, Genres und Reihen aufräumen',
    hint: 'Einen Namen in allen eigenen Büchern ändern oder mehrere zusammenlegen.',
  }, async (body) => {
    let kind = 'author';
    let data = await api.listNames(kind);
    let query = '';
    const checked = new Set();
    const countOf = (name) => data.items.find((i) => i.name === name)?.count || 0;

    const apply = async (from, to) => {
      const target = to.trim();
      const others = from.filter((n) => n !== target);
      if (!target || !others.length) {
        toast(target ? 'Der Name ist unverändert.' : 'Bitte einen Namen eingeben.', 'error');
        return;
      }
      const ok = await confirmDialog({
        title: others.length > 1 || countOf(target) ? 'Namen zusammenlegen' : 'Namen ändern',
        message: `${others.map((n) => `„${n}“ (${bookCount(countOf(n))})`).join(', ')} wird zu „${target}“. Dafür gibt es kein Rückgängig.`,
        confirmLabel: 'Übernehmen',
      });
      if (!ok) return;
      try {
        const res = await api.renameNames(kind, others, target);
        toast(`${bookCount(res.affected)} geändert.`, 'ok');
        checked.clear();
        data = await api.listNames(kind);
        render();
        await refreshLibrary();
      } catch (err) {
        toast(err.message, 'error');
      }
    };

    const renderRows = () => {
      const q = fold(query);
      const hits = data.items.filter((i) => checked.has(i.name) || fold(i.name).includes(q))
        .sort((a, b) => Number(checked.has(b.name)) - Number(checked.has(a.name)));
      $('[data-names-list]', body).innerHTML = hits.slice(0, MAX_ROWS).map((i) => `
        <li><label class="checkbox-row names-row">
          <input type="checkbox" value="${esc(i.name)}"${checked.has(i.name) ? ' checked' : ''} />
          <span>${esc(i.name)}</span><span class="tool-sub">${bookCount(i.count)}</span>
        </label></li>`).join('') || '<li class="tool-sub">Keine passenden Namen.</li>';
      $('[data-names-count]', body).textContent = hits.length > MAX_ROWS
        ? `${MAX_ROWS} von ${hits.length} angezeigt. Suche genauer eingrenzen.` : '';
    };

    const renderForm = () => {
      const form = $('[data-names-form]', body);
      form.hidden = !checked.size;
      $('button', form).textContent = checked.size > 1 ? `${checked.size} zusammenlegen` : 'Umbenennen';
    };

    const render = () => {
      const meta = KINDS.find((k) => k.key === kind);
      body.innerHTML = `
        <div class="seg-group" role="group" aria-label="Was aufräumen">
          ${KINDS.map((k) => `<button type="button" data-names-kind="${k.key}" aria-pressed="${k.key === kind}">${k.label}</button>`).join('')}
        </div>
        ${data.groups.length ? `
          <h3 class="panel-title">Vermutlich gleich</h3>
          <ul class="tool-list">
            ${data.groups.map((g, gi) => `
              <li class="tool-row" data-names-group="${gi}">
                <fieldset class="names-group">
                  <legend class="sr-only">Schreibweise, die bleibt</legend>
                  ${g.map((n, i) => `
                    <label class="checkbox-row names-row">
                      <input type="radio" name="names-g${gi}" value="${esc(n)}"${i === 0 ? ' checked' : ''} />
                      <span>${esc(n)}</span><span class="tool-sub">${bookCount(countOf(n))}</span>
                    </label>`).join('')}
                </fieldset>
                <span class="tool-row-actions"><button type="button" class="btn btn--outline btn--sm" data-names-join title="Alle Schreibweisen durch die gewählte ersetzen">Zusammenlegen</button></span>
              </li>`).join('')}
          </ul>` : ''}
        <div class="field">
          <label for="names-search">${esc(meta.one)} suchen</label>
          <input type="search" id="names-search" class="input" value="${esc(query)}" placeholder="${data.items.length} ${esc(meta.label)}" autocomplete="off" />
        </div>
        <ul class="names-list" data-names-list></ul>
        <p class="tool-sub" data-names-count role="status"></p>
        <form class="names-form" data-names-form hidden>
          <div class="field">
            <label for="names-to">Neuer Name</label>
            <input type="text" id="names-to" class="input" maxlength="200" autocomplete="off" />
          </div>
          <button type="submit" class="btn btn--primary btn--sm" title="Neuen Namen in allen Büchern setzen">Umbenennen</button>
        </form>`;

      body.querySelectorAll('[data-names-kind]').forEach((btn) => btn.addEventListener('click', async () => {
        if (btn.dataset.namesKind === kind) return;
        try {
          data = await api.listNames(btn.dataset.namesKind);
          kind = btn.dataset.namesKind;
          query = '';
          checked.clear();
          render();
          $(`[data-names-kind="${kind}"]`, body).focus();
        } catch (err) {
          toast(err.message, 'error');
        }
      }));
      body.querySelectorAll('[data-names-group]').forEach((row) => {
        $('[data-names-join]', row).addEventListener('click', () => {
          apply(data.groups[Number(row.dataset.namesGroup)], $('input:checked', row).value);
        });
      });
      $('#names-search', body).addEventListener('input', (e) => { query = e.target.value; renderRows(); });
      $('[data-names-list]', body).addEventListener('change', (e) => {
        const name = e.target.value;
        if (e.target.checked) checked.add(name);
        else checked.delete(name);
        // Vorschlag: der häufigste gewählte Name.
        $('#names-to', body).value = [...checked].sort((a, b) => countOf(b) - countOf(a))[0] || '';
        renderForm();
      });
      $('[data-names-form]', body).addEventListener('submit', (e) => {
        e.preventDefault();
        apply([...checked], $('#names-to', body).value);
      });
      renderRows();
      renderForm();
    };
    render();
  });
}
