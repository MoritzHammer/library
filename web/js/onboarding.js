// Einrichtung für neue Nutzer (T87). Wird per dynamischem import() aus app.js geladen, nur wenn
// state.me.onboarding_done === false (strikt) oder manuell gestartet. Die Schritte nutzen die
// vorhandenen Einstellungsblöcke. Formulare speichern beim Klick auf "Weiter"; schlägt das fehl,
// bleibt der Schritt offen. Der aktuelle Schritt liegt in sessionStorage (übersteht Reload).
import { api } from './api.js';
import { esc, toast } from './ui.js';
import { renderBackgroundBlock } from './ui-prefs.js';
import { setCoverPrefs, getCoverPrefs } from './cover-prefs.js';
import { modeSegmentHtml, mountUserMenus } from './user-menu.js';
import { syncModeButtons } from './bunt-mode.js';
import { createSettingsSections } from './tools.js';
import { brandMarkGridSvg } from './brand.js';

const STEP_KEY = 'bib:onb-step';
const CLOSED_KEY = 'bib:onb-closed';
const COVER_LABELS = [['klein', 'Klein'], ['mittel', 'Mittel'], ['gross', 'Groß']];

let active = null;

// Öffnet den Assistenten. `manual` startet ihn von vorn, auch wenn er schon erledigt ist.
export function openOnboarding({ state, deps, manual = false, startTour = null } = {}) {
  if (active) return;
  if (!manual && sessionStorage.getItem(CLOSED_KEY)) return;
  const steps = buildSteps(state);
  const stored = Number(sessionStorage.getItem(STEP_KEY) || 0);
  const index = manual ? 0 : Math.min(Math.max(stored, 0), steps.length - 1);
  if (manual) sessionStorage.removeItem(CLOSED_KEY);
  const root = document.createElement('div');
  root.className = 'onb';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'onb-title');
  document.body.append(root);
  document.body.classList.add('is-guided');
  const lastFocus = document.activeElement;
  active = { root, state, deps, steps, index, busy: false, lastFocus, startTour, stepData: {} };
  root.addEventListener('keydown', onKeydown);
  renderStep();
  root.querySelector('.onb-panel')?.focus();
}

function buildSteps(state) {
  const isMulti = state.me?.auth_mode && state.me.auth_mode !== 'none';
  return [
    { id: 'welcome', title: 'Willkommen', render: renderWelcome, save: saveWelcome },
    { id: 'look', title: 'Darstellung', render: renderLook },
    { id: 'books', title: 'Bücher hinzufügen', render: renderBooks },
    { id: 'reader', title: 'E-Reader verbinden', render: renderReader },
    { id: 'share', title: 'Freigaben', render: renderShare, save: saveShare, multi: isMulti },
    { id: 'goal', title: 'Jahresziel', render: renderGoal, save: saveGoal },
  ];
}

function renderStep() {
  const { root, steps, index } = active;
  const step = steps[index];
  const total = steps.length;
  const pct = Math.round(((index + 1) / total) * 100);
  const isLast = index === total - 1;
  sessionStorage.setItem(STEP_KEY, String(index));
  root.innerHTML = `
    <div class="onb-panel" tabindex="-1">
      <header class="onb-head">
        <span class="onb-eyebrow">EINRICHTUNG · Schritt ${index + 1} von ${total}</span>
        <button type="button" class="btn btn--outline btn--sm" id="onb-skip-all" title="Einrichtung überspringen">Einrichtung überspringen</button>
      </header>
      <div class="onb-progress" role="progressbar" aria-label="Fortschritt der Einrichtung" aria-valuemin="1" aria-valuemax="${total}" aria-valuenow="${index + 1}" aria-valuetext="Schritt ${index + 1} von ${total}">
        <span style="width:${pct}%"></span>
      </div>
      <h2 class="onb-title" id="onb-title">${esc(step.title)}</h2>
      <div class="onb-body" id="onb-body"></div>
      <p class="onb-error" id="onb-error" role="alert" hidden></p>
      <footer class="onb-foot">
        <button type="button" class="btn btn--outline" id="onb-back" ${index === 0 ? 'hidden' : ''} title="Zum vorherigen Schritt">Zurück</button>
        <span class="onb-foot-end">
          ${isLast ? '' : '<button type="button" class="btn btn--outline" id="onb-skip" title="Diesen Schritt überspringen">Schritt überspringen</button>'}
          ${isLast ? '<button type="button" class="btn btn--outline" id="onb-tour" title="Funktionen in einer kurzen Tour zeigen">Funktionen zeigen</button>' : ''}
          <button type="button" class="btn ${isLast ? 'btn--accent' : 'btn--primary'}" id="onb-next" title="${isLast ? 'Einrichtung abschließen' : 'Weiter'}">${isLast ? 'Loslegen' : 'Weiter'}</button>
        </span>
      </footer>
    </div>`;
  const body = root.querySelector('#onb-body');
  step.render(body, active);
  syncModeButtons();
  root.querySelector('#onb-skip-all').addEventListener('click', () => finish());
  root.querySelector('#onb-back')?.addEventListener('click', () => go(-1));
  root.querySelector('#onb-skip')?.addEventListener('click', () => go(1));
  root.querySelector('#onb-next').addEventListener('click', () => go(1, { save: true }));
  root.querySelector('#onb-tour')?.addEventListener('click', () => go(1, { save: true, tour: true }));
}

// Wechselt den Schritt. Mit `save` wird zuerst der Formularinhalt gespeichert; im letzten Schritt
// schließt das den Assistenten ab (optional mit Tour).
async function go(delta, { save = false, tour = false } = {}) {
  if (active.busy) return;
  const step = active.steps[active.index];
  if (save && step.save) {
    setError('');
    setBusy(true);
    try {
      await step.save(active);
    } catch (err) {
      setBusy(false);
      setError(`Speichern hat nicht geklappt (${err?.message || 'Fehler'}). Versuch es noch einmal oder überspringe den Schritt.`);
      return;
    }
    setBusy(false);
  }
  const next = active.index + delta;
  if (next >= active.steps.length) {
    if (save) finish({ tour });
    return;
  }
  if (next < 0) return;
  active.index = next;
  renderStep();
  active.root.querySelector('.onb-title')?.setAttribute('tabindex', '-1');
  active.root.querySelector('.onb-panel')?.focus();
}

function setBusy(on) {
  active.busy = on;
  active.root.querySelectorAll('.onb-foot button').forEach((b) => { b.disabled = on; });
}

function setError(msg) {
  const el = active?.root.querySelector('#onb-error');
  if (!el) return;
  el.textContent = msg;
  el.hidden = !msg;
}

// Abschluss oder Überspringen: setzt onboarding_done. Scheitert der Aufruf, wird nicht erneut
// geöffnet, bis die Sitzung endet.
async function finish({ tour = false } = {}) {
  if (!active || active.busy) return;
  setBusy(true);
  let saved = true;
  try {
    await api.setOnboarding({ onboarding_done: true });
  } catch {
    saved = false;
  }
  const { state, startTour } = active;
  sessionStorage.setItem(CLOSED_KEY, '1');
  sessionStorage.removeItem(STEP_KEY);
  if (saved && state.me) state.me.onboarding_done = true;
  if (!saved) toast('Die Einrichtung konnte nicht gespeichert werden. Du findest sie in den Generellen Einstellungen.', 'error');
  close();
  if (tour && startTour) startTour();
}

function close() {
  if (!active) return;
  const { root, lastFocus } = active;
  active = null;
  root.remove();
  document.body.classList.remove('is-guided');
  if (lastFocus && lastFocus.isConnected) lastFocus.focus?.();
}

function onKeydown(e) {
  if (!active) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    finish();
    return;
  }
  if (e.key !== 'Tab') return;
  const focusable = [...active.root.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]')]
    .filter((el) => el.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && (document.activeElement === first || !active.root.contains(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

// ─── Schritte ───

function renderWelcome(host, ctx) {
  const me = ctx.state.me || {};
  host.innerHTML = `
    <div class="onb-brand">${brandMarkGridSvg()}</div>
    <p class="onb-lead">Schön, dass du da bist. In zwei Minuten richtest du die Bibliothek ein. Jeder Schritt ist überspringbar, und alles lässt sich später ändern.</p>
    <div class="field onb-field">
      <label for="onb-name">Anzeigename</label>
      <input type="text" id="onb-name" class="input" maxlength="60" value="${esc(me.display_name || '')}" placeholder="${esc(me.username || '')}" autocomplete="nickname" />
      <span class="meta-label">So erscheinst du in der Seitenleiste und im Lesekreis.</span>
    </div>`;
}

async function saveWelcome(ctx) {
  const name = ctx.root.querySelector('#onb-name')?.value.trim().slice(0, 60) || '';
  await api.updateMySettings({ display_name: name });
  if (ctx.state.me) ctx.state.me.display_name = name || ctx.state.me.username;
  mountUserMenus(ctx.state.me);
}

function renderLook(host) {
  const size = getCoverPrefs().coverSize;
  host.innerHTML = `
    <p class="onb-lead">Tag, Nacht oder Bunt. Die Auswahl gilt sofort.</p>
    <div class="onb-row">${modeSegmentHtml('onb-mode')}</div>
    <p class="meta-label onb-sub">Covergröße</p>
    <div class="seg-group onb-cover-group" role="group" aria-label="Covergröße">
      ${COVER_LABELS.map(([v, l]) => `<button type="button" data-onb-cover="${v}" aria-pressed="${String(v === size)}" title="Covergröße ${l}">${l}</button>`).join('')}
    </div>
    <div id="onb-bg"></div>`;
  host.querySelectorAll('[data-onb-cover]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setCoverPrefs({ coverSize: btn.dataset.onbCover });
      host.querySelectorAll('[data-onb-cover]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    });
  });
  renderBackgroundBlock(host.querySelector('#onb-bg'));
}

function renderBooks(host) {
  const items = [
    ['Hochladen', 'E-Books und Dateien über „Buch hinzufügen“ ablegen. Die Taste U öffnet den Upload.'],
    ['ISBN scannen', 'Mit der Kamera einen Barcode erfassen. Auf dem Handy liegt der Scanner in der Seitenleiste.'],
    ['Import', 'Goodreads- und BookBuddy-Dateien kommen unter Generelle Einstellungen, Import und Export.'],
    ['BookDrop', 'Neue E-Books aus dem Inbox-Ordner übernimmt „Inbox scannen“ unter Generelle Einstellungen, Bibliothek und Wartung.'],
  ];
  host.innerHTML = `
    <p class="onb-lead">So kommen Bücher nach der Einrichtung in deine Bibliothek.</p>
    <ul class="onb-cards">
      ${items.map(([t, d]) => `<li class="onb-card"><strong>${esc(t)}</strong><span class="meta-label">${esc(d)}</span></li>`).join('')}
    </ul>`;
}

function renderReader(host, ctx) {
  const S = createSettingsSections(ctx.deps);
  host.innerHTML = `
    <p class="onb-lead">OPDS für Kataloge, KOSync für den Lesefortschritt. Bücher im Regal Kindle gelten als in deinem Besitz.</p>
    <div id="onb-sync"></div>`;
  S.renderSyncBlock(host.querySelector('#onb-sync'), { open: true });
}

function renderShare(host, ctx) {
  const me = ctx.state.me || {};
  const check = (id, label, on, hint) => `
    <label class="checkbox-row">
      <input type="checkbox" id="${id}" ${on ? 'checked' : ''} />
      <span>${esc(label)}<span class="meta-label onb-hint">${esc(hint)}</span></span>
    </label>`;
  host.innerHTML = `
    <p class="onb-lead">Angehakte Bereiche sind für alle sichtbar, auch ohne Anmeldung. Entferne den Haken bei allem, was privat bleiben soll.</p>
    <div class="tools-check-row onb-checks">
      ${check('onb-pub-profile', 'Öffentliche Bibliothek', me.public_profile !== false, 'Startseite und Profil')}
      ${check('onb-pub-reading', 'Aktuell am Lesen', me.public_reading === true, 'Nur das Buch, das du gerade liest')}
      ${check('onb-pub-wishlist', 'Wunschliste öffentlich', me.public_wishlist !== false, 'Andere sehen deine Wünsche')}
      ${check('onb-accept', 'Buchvorschläge annehmen', me.accept_suggestions !== false, 'Andere dürfen dir Bücher vorschlagen')}
    </div>
    ${me.features?.circle ? '<div id="onb-circle" class="onb-circle"><p class="meta-label">Lesekreis wird geladen…</p></div>' : ''}`;
  if (me.features?.circle) {
    api.circleSettings().then((cs) => {
      const box = host.querySelector('#onb-circle');
      if (!box || !box.isConnected) return;
      ctx.circle = cs;
      box.innerHTML = `
        <div class="field onb-field">
          <label for="onb-circle-mode">Lesekreis: Katalog</label>
          <select id="onb-circle-mode" class="select">
            <option value="private" ${cs.catalog_mode === 'private' ? 'selected' : ''}>Aus (Katalog privat)</option>
            <option value="metadata" ${cs.catalog_mode === 'metadata' ? 'selected' : ''}>Nur Metadaten (Übernahme auf Anfrage)</option>
            <option value="direct_clone" ${cs.catalog_mode === 'direct_clone' ? 'selected' : ''}>Metadaten und E-Book-Direktübernahme</option>
          </select>
        </div>`;
    }).catch(() => {
      const box = host.querySelector('#onb-circle');
      if (box) box.innerHTML = '<p class="meta-label">Lesekreis-Einstellungen konnten nicht geladen werden. Du findest sie später in den Profileinstellungen.</p>';
    });
  }
}

async function saveShare(ctx) {
  const root = ctx.root;
  const get = (id) => root.querySelector(`#${id}`)?.checked;
  await api.updateMySettings({
    public_profile: get('onb-pub-profile'),
    public_reading: get('onb-pub-reading'),
    public_wishlist: get('onb-pub-wishlist'),
    accept_suggestions: get('onb-accept'),
  });
  Object.assign(ctx.state.me, {
    public_profile: get('onb-pub-profile'),
    public_reading: get('onb-pub-reading'),
    public_wishlist: get('onb-pub-wishlist'),
    accept_suggestions: get('onb-accept'),
  });
  const mode = root.querySelector('#onb-circle-mode')?.value;
  if (mode && ctx.circle) {
    const saved = await api.updateCircleSettings({ ...ctx.circle, catalog_mode: mode });
    ctx.circle = saved || { ...ctx.circle, catalog_mode: mode };
  }
}

function renderGoal(host) {
  const year = new Date().getFullYear();
  host.innerHTML = `
    <p class="onb-lead">Wie viele Bücher willst du ${year} lesen? Ohne Eingabe gibt es kein Ziel.</p>
    <div class="field onb-field onb-goal">
      <label for="onb-goal">Bücher in ${year}</label>
      <input type="number" id="onb-goal" class="input" min="1" max="999" inputmode="numeric" placeholder="z. B. 12" />
    </div>`;
}

async function saveGoal(ctx) {
  const raw = ctx.root.querySelector('#onb-goal')?.value.trim() || '';
  if (!raw) return;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 999) throw new Error('Bitte eine ganze Zahl zwischen 1 und 999 eingeben');
  await api.saveGoal(new Date().getFullYear(), { target_books: n });
}
