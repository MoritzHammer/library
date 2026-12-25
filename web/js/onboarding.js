// Einrichtung für neue Nutzer (T87, Umbau 17.12.). Drei Wege: „Einrichtung starten“, „Später“
// (nur im Browser gemerkt, frühestens am nächsten Tag) und „Nicht mehr anzeigen“ (auf dem Server,
// gilt auf allen Geräten). Mitten drin verlassen: auf der Übersicht erscheint ein ruhiger Hinweis.
// Wird per dynamischem import() geladen, nur wenn der Server die Einrichtung noch als offen meldet.
import { html, render } from '/kit/js/dom.js';
import { api } from './api.js';
import { toast } from './ui.js';
import { renderBackgroundBlock } from './ui-prefs.js';
import { setCoverPrefs, getCoverPrefs } from './cover-prefs.js';
import { modeSegmentHtml, mountUserMenus } from './user-menu.js';
import { syncModeButtons } from './theme.js';
import { createSettingsSections } from './tools.js';
import { brandMarkGridSvg } from './brand.js';
import { todayIso } from './dates.js';

const COVER_LABELS = [['klein', 'Klein'], ['mittel', 'Mittel'], ['gross', 'Groß']];

// Lokale Merkzettel je Nutzer: Schritt, „Später“-Tag, noch nicht gespeicherte Entscheidung.
const keysFor = (me) => {
  const u = me?.username || 'local';
  return { step: `bib:onb-step:${u}`, later: `bib:onb-later:${u}`, pending: `bib:onb-pending:${u}` };
};
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, String(v)); } catch { /* gesperrter Speicher */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* gesperrter Speicher */ } },
};

let active = null;

// Beim Start: offene Entscheidung nachreichen, dann Assistent oder Hinweis wählen.
export async function startOnboardingIfDue(opts) {
  const { state } = opts;
  const me = state.me || {};
  const k = keysFor(me);
  const pending = store.get(k.pending);
  if (pending) {
    const saved = await flushDecision(state, pending);
    if (!saved) return;
  }
  if (me.onboarding_done !== false) return;
  if (Number(store.get(k.step) || 0) >= 1) return; // mitten drin: Hinweis auf der Übersicht
  if (store.get(k.later) === todayIso()) return; // heute „Später“
  openOnboarding({ ...opts, manual: false });
}

// Öffnet den Assistenten. `manual` startet ihn von vorn, `resume` setzt beim gemerkten Schritt fort.
export function openOnboarding({ state, deps, manual = false, startTour = null, resume = false } = {}) {
  if (active) return;
  const steps = buildSteps(state);
  const stored = Number(store.get(keysFor(state.me).step) || 0);
  const index = resume && !manual ? Math.min(Math.max(stored, 0), steps.length - 1) : 0;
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

// Kleiner Hinweis auf der Übersicht, wenn der Assistent mitten drin verlassen wurde.
export function mountResumeHint(viewRoot, { state, deps, startTour = null } = {}) {
  const me = state?.me || {};
  if (!viewRoot || me.onboarding_done !== false) return;
  const step = Number(store.get(keysFor(me).step) || 0);
  if (step < 1) return;
  const total = buildSteps(state).length;
  viewRoot.querySelector('#onb-resume')?.remove();
  const el = document.createElement('section');
  el.className = 'panel onb-resume';
  el.id = 'onb-resume';
  render(el, html`
    <h2 class="panel-title">Einrichtung fortsetzen (Schritt ${step + 1} von ${total})</h2>
    <div class="settings-setup-actions">
      <button type="button" class="btn btn--primary btn--sm" data-onb-resume>Fortsetzen</button>
      <button type="button" class="btn btn--outline btn--sm" data-onb-never>Nicht mehr anzeigen</button>
    </div>`);
  viewRoot.prepend(el);
  el.querySelector('[data-onb-resume]').addEventListener('click', () => {
    el.remove();
    openOnboarding({ state, deps, startTour, resume: true });
  });
  el.querySelector('[data-onb-never]').addEventListener('click', async () => {
    await decideNever(state);
    el.remove();
  });
}

// Speichert „Nicht mehr anzeigen“. Scheitert der Aufruf, gilt es lokal und wird beim nächsten Start nachgereicht.
async function decideNever(state) {
  const me = state.me || {};
  const k = keysFor(me);
  me.onboarding_done = true;
  me.onboarding_state = 'uebersprungen';
  store.del(k.step);
  try {
    const res = await api.setOnboarding({ skipped: true });
    Object.assign(me, { onboarding_done: res.onboarding_done, onboarding_state: res.onboarding_state, onboarding_at: res.onboarding_at });
    store.del(k.pending);
    return true;
  } catch {
    store.set(k.pending, 'skipped');
    toast('Gespeichert. Wir merken es uns, sobald du wieder online bist.', 'ok');
    return false;
  }
}

async function flushDecision(state, pending) {
  const me = state.me || {};
  const k = keysFor(me);
  try {
    await api.setOnboarding(pending === 'done' ? { onboarding_done: true } : { skipped: true });
    me.onboarding_done = true;
    store.del(k.pending);
    store.del(k.step);
    return true;
  } catch {
    me.onboarding_done = true;
    return false;
  }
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

function exitRowHtml() {
  return html`
    <div class="onb-exit" id="onb-exit" hidden>
      <p class="hint">Wie soll es weitergehen?</p>
      <div class="onb-exit-actions">
        <button type="button" class="btn btn--outline" id="onb-later" title="Später erinnern, frühestens morgen">Später</button>
        <button type="button" class="btn btn--outline" id="onb-never" title="Einrichtung nicht mehr anbieten">Nicht mehr anzeigen</button>
      </div>
    </div>`;
}

function renderStep() {
  const { root, steps, index } = active;
  const step = steps[index];
  const total = steps.length;
  const pct = Math.round(((index + 1) / total) * 100);
  const isFirst = index === 0;
  const isLast = index === total - 1;
  store.set(keysFor(active.state.me).step, index);
  render(root, html`
    <div class="onb-panel" tabindex="-1">
      <header class="onb-head">
        <span class="onb-eyebrow">Schritt ${index + 1} von ${total}</span>
        ${isFirst ? '' : html`<button type="button" class="btn btn--outline btn--sm" id="onb-exit-toggle" aria-expanded="false" title="Einrichtung verlassen">Beenden</button>`}
      </header>
      <div class="onb-progress" role="progressbar" aria-label="Fortschritt der Einrichtung" aria-valuemin="1" aria-valuemax="${total}" aria-valuenow="${index + 1}" aria-valuetext="Schritt ${index + 1} von ${total}">
        <span data-vars="--value:${pct}%"></span>
      </div>
      <h2 class="onb-title" id="onb-title">${step.title}</h2>
      <div class="onb-body" id="onb-body"></div>
      <p class="onb-error" id="onb-error" role="alert" hidden></p>
      ${isFirst ? '' : exitRowHtml()}
      <footer class="onb-foot">
        <button type="button" class="btn btn--outline" id="onb-back" ${isFirst ? 'hidden' : ''} title="Zum vorherigen Schritt">Zurück</button>
        <span class="onb-foot-end">
          ${isFirst ? html`<button type="button" class="btn btn--outline" id="onb-later0" title="Später erinnern, frühestens morgen">Später</button><button type="button" class="btn btn--outline" id="onb-never0" title="Einrichtung nicht mehr anbieten">Nicht mehr anzeigen</button>` : ''}
          ${!isFirst && !isLast ? html`<button type="button" class="btn btn--outline" id="onb-skip" title="Diesen Schritt überspringen">Schritt überspringen</button>` : ''}
          ${isLast ? html`<button type="button" class="btn btn--outline" id="onb-tour" title="Funktionen in einer kurzen Tour zeigen">Funktionen zeigen</button>` : ''}
          <button type="button" class="btn ${isLast ? 'btn--accent' : 'btn--primary'}" id="onb-next" title="${isFirst ? 'Einrichtung starten' : isLast ? 'Einrichtung abschließen' : 'Weiter'}">${isFirst ? 'Einrichtung starten' : isLast ? 'Loslegen' : 'Weiter'}</button>
        </span>
      </footer>
    </div>`);
  const body = root.querySelector('#onb-body');
  step.render(body, active);
  syncModeButtons();
  root.querySelector('#onb-exit-toggle')?.addEventListener('click', toggleExit);
  root.querySelector('#onb-later')?.addEventListener('click', () => later());
  root.querySelector('#onb-never')?.addEventListener('click', () => never());
  root.querySelector('#onb-later0')?.addEventListener('click', () => later());
  root.querySelector('#onb-never0')?.addEventListener('click', () => never());
  root.querySelector('#onb-back')?.addEventListener('click', () => go(-1));
  root.querySelector('#onb-skip')?.addEventListener('click', () => go(1));
  root.querySelector('#onb-next').addEventListener('click', () => go(1, { save: true }));
  root.querySelector('#onb-tour')?.addEventListener('click', () => go(1, { save: true, tour: true }));
}

function toggleExit() {
  const row = active?.root.querySelector('#onb-exit');
  const btn = active?.root.querySelector('#onb-exit-toggle');
  if (!row || !btn) return;
  row.hidden = !row.hidden;
  btn.setAttribute('aria-expanded', String(!row.hidden));
  if (!row.hidden) row.querySelector('#onb-later')?.focus();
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
  active.root.querySelectorAll('.onb-foot button, .onb-exit button').forEach((b) => { b.disabled = on; });
}

function setError(msg) {
  const el = active?.root.querySelector('#onb-error');
  if (!el) return;
  el.textContent = msg;
  el.hidden = !msg;
}

// „Später“: nur lokal, frühestens am nächsten Tag. Schritt bleibt gemerkt.
function later() {
  if (!active) return;
  store.set(keysFor(active.state.me).later, todayIso());
  close();
}

// „Nicht mehr anzeigen“: auf dem Server (oder lokal, wenn das Speichern scheitert).
async function never() {
  if (!active || active.busy) return;
  setBusy(true);
  await decideNever(active.state);
  close();
}

// Abschluss: setzt onboarding_done. Scheitert der Aufruf, gilt er lokal bis zum nächsten Start.
async function finish({ tour = false } = {}) {
  if (!active || active.busy) return;
  setBusy(true);
  const { state, startTour } = active;
  const k = keysFor(state.me);
  state.me.onboarding_done = true;
  state.me.onboarding_state = 'erledigt';
  try {
    const res = await api.setOnboarding({ onboarding_done: true });
    Object.assign(state.me, { onboarding_at: res.onboarding_at });
    store.del(k.pending);
  } catch {
    store.set(k.pending, 'done');
    toast('Gespeichert. Wir merken es uns, sobald du wieder online bist.', 'ok');
  }
  store.del(k.step);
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
    later();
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
  render(host, html`
    <div class="onb-brand">${brandMarkGridSvg()}</div>
    <p class="onb-lead">Schön, dass du da bist. In zwei Minuten richtest du die Bibliothek ein. Jeder Schritt ist überspringbar, und alles lässt sich unter Mehr, Einstellungen ändern.</p>
    <div class="field onb-field">
      <label for="onb-name">Anzeigename</label>
      <input type="text" id="onb-name" class="input" maxlength="60" value="${me.display_name || ''}" placeholder="${me.username || ''}" autocomplete="nickname" />
      <span class="meta-label">So erscheinst du im Menü und im Lesekreis.</span>
    </div>`);
}

async function saveWelcome(ctx) {
  const name = ctx.root.querySelector('#onb-name')?.value.trim().slice(0, 60) || '';
  await api.updateMySettings({ display_name: name });
  if (ctx.state.me) ctx.state.me.display_name = name || ctx.state.me.username;
  mountUserMenus(ctx.state.me);
}

function renderLook(host) {
  const size = getCoverPrefs().coverSize;
  render(host, html`
    <p class="onb-lead">Tag, Nacht oder Bunt. Die Auswahl gilt sofort und lässt sich unter Einstellungen ändern.</p>
    <div class="onb-row">${modeSegmentHtml('onb-mode')}</div>
    <p class="meta-label onb-sub">Covergröße</p>
    <div class="seg-group onb-cover-group" role="group" aria-label="Covergröße">
      ${COVER_LABELS.map(([v, l]) => html`<button type="button" data-onb-cover="${v}" aria-pressed="${String(v === size)}" title="Covergröße ${l}">${l}</button>`)}
    </div>
    <div id="onb-bg"></div>`);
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
    ['Hinzufügen', 'E-Books über „+ Buch“ oben rechts hochladen oder ablegen.'],
    ['ISBN scannen', 'Ebenfalls über „+ Buch“ oben rechts: Die Kamera liest den Barcode.'],
    ['Import', 'Goodreads- und BookBuddy-Dateien importierst du unter Mehr, Einstellungen, Bibliothek.'],
    ['BookDrop', 'Neue Dateien aus dem Inbox-Ordner holt „Inbox scannen“ unter Mehr, Einstellungen, Bibliothek.'],
  ];
  render(host, html`
    <p class="onb-lead">So kommen Bücher nach der Einrichtung in deine Bibliothek.</p>
    <ul class="onb-cards">
      ${items.map(([t, d]) => html`<li class="onb-card"><strong>${t}</strong><span class="meta-label">${d}</span></li>`)}
    </ul>`);
}

function renderReader(host, ctx) {
  const S = createSettingsSections(ctx.deps);
  render(host, html`
    <p class="onb-lead">OPDS für Kataloge, KOSync für den Lesefortschritt. Bücher im Regal Kindle gelten als in deinem Besitz.</p>
    <div id="onb-sync"></div>`);
  S.renderSyncBlock(host.querySelector('#onb-sync'), { open: true });
}

function renderShare(host, ctx) {
  const me = ctx.state.me || {};
  const check = (id, label, on, hint) => html`
    <label class="checkbox-row">
      <input type="checkbox" id="${id}" ${on ? 'checked' : ''} />
      <span>${label}<span class="meta-label onb-hint">${hint}</span></span>
    </label>`;
  render(host, html`
    <p class="onb-lead">Angehakte Bereiche sind für alle sichtbar, auch ohne Anmeldung. Entferne den Haken bei allem, was privat bleiben soll.</p>
    <div class="tools-check-row onb-checks">
      ${check('onb-pub-profile', 'Öffentliche Bibliothek', me.public_profile !== false, 'Startseite und Profil')}
      ${check('onb-pub-reading', 'Aktuell am Lesen', me.public_reading === true, 'Nur das Buch, das du gerade liest')}
      ${check('onb-pub-wishlist', 'Wunschliste öffentlich', me.public_wishlist !== false, 'Andere sehen deine Wünsche')}
      ${check('onb-accept', 'Buchvorschläge annehmen', me.accept_suggestions !== false, 'Andere dürfen dir Bücher vorschlagen')}
    </div>
    ${me.features?.circle ? html`<div id="onb-circle" class="onb-circle"><p class="meta-label">Lesekreis wird geladen…</p></div>` : ''}`);
  if (me.features?.circle) {
    api.circleSettings().then((cs) => {
      const box = host.querySelector('#onb-circle');
      if (!box || !box.isConnected) return;
      ctx.circle = cs;
      render(box, html`
        <div class="field onb-field">
          <label for="onb-circle-mode">Lesekreis: Katalog</label>
          <select id="onb-circle-mode" class="select">
            <option value="private" ${cs.catalog_mode === 'private' ? 'selected' : ''}>Aus (Katalog privat)</option>
            <option value="metadata" ${cs.catalog_mode === 'metadata' ? 'selected' : ''}>Nur Metadaten (Übernahme auf Anfrage)</option>
            <option value="direct_clone" ${cs.catalog_mode === 'direct_clone' ? 'selected' : ''}>Metadaten und E-Book-Direktübernahme</option>
          </select>
        </div>`);
    }).catch(() => {
      const box = host.querySelector('#onb-circle');
      if (box) render(box, html`<p class="meta-label">Lesekreis-Einstellungen konnten nicht geladen werden. Du findest sie später unter Einstellungen, Konto.</p>`);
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
  render(host, html`
    <p class="onb-lead">Wie viele Bücher willst du ${year} lesen? Ohne Eingabe gibt es kein Ziel.</p>
    <div class="field onb-field onb-goal">
      <label for="onb-goal">Bücher in ${year}</label>
      <input type="number" id="onb-goal" class="input" min="1" max="999" inputmode="numeric" placeholder="z. B. 12" />
    </div>`);
}

async function saveGoal(ctx) {
  const raw = ctx.root.querySelector('#onb-goal')?.value.trim() || '';
  if (!raw) return;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 999) throw new Error('Bitte eine ganze Zahl zwischen 1 und 999 eingeben');
  await api.saveGoal(new Date().getFullYear(), { target_books: n });
}
