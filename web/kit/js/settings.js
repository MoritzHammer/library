// Einstellungen: eine Liste mit Unterseiten. Adressen, Reihenfolge und Pflichtseiten stehen fest, siehe RULES.md.
//   #/settings                     Liste, ab 641 px daneben die Seite „Konto“
//   #/settings/<seite>             Unterseite
//   #/settings/<seite>?sec=<id>    Unterseite, Block aufgeklappt und angesprungen
// Braucht /kit/css/settings.css und GET /api/me (siehe account.js).
import { getMe, hasLogin, logoutUrl, nameOf } from './account.js';
import { api } from './api.js';
import { renderBackgroundPicker } from './backgrounds.js';
import { $, html, render } from './dom.js';
import { getSidebar, setSidebar } from './sidebar.js';
import { syncThemeButtons, themeLabel, themeSwitch } from './theme.js';
import { toast } from './ui.js';

const REQUIRED = { konto: 'Konto', darstellung: 'Darstellung', hilfe: 'Hilfe', verwaltung: 'Verwaltung' };
const wide = matchMedia('(min-width: 641px)');

/**
 * Routen für startRouter. Jede Seite ist { value(me), blocks: [Block] }, value steht rechts in der Liste.
 * konto, darstellung, hilfe und verwaltung sind Pflicht. tools ist die eine Seite für alle Werkzeuge und heißt
 * „Werkzeuge“ oder nach den Daten der App ({ key: 'bibliothek', name: 'Bibliothek', … }). more sind weitere eigene
 * Seiten mit key und name, zum Beispiel Geräte. Verwaltung sehen nur Admins, der Server prüft zusätzlich.
 *
 * Block: { id: 'sec-…', title, hint, render(host, { me, signal }), fold, desktop }
 *   fold: zugeklappt, Inhalt lädt erst beim Öffnen (Werkzeuge). desktop: nur ab 961 px.
 */
export function settingsRoutes({ konto, darstellung, tools = null, more = [], hilfe, verwaltung }) {
  const given = { konto, darstellung, hilfe, verwaltung };
  for (const [key, name] of Object.entries(REQUIRED)) {
    if (!given[key]?.blocks?.length) throw new Error(`Einstellungen: Die Pflichtseite „${name}“ fehlt oder ist leer.`);
  }
  const must = (key) => ({ ...given[key], key, name: REQUIRED[key] });
  const pages = [
    must('konto'),
    { value: themeLabel, ...must('darstellung') },
    ...(tools ? [{ key: 'werkzeuge', name: 'Werkzeuge', ...tools }] : []),
    ...more,
    must('hilfe'),
    { ...must('verwaltung'), admin: true },
  ];
  const route = (path, title, page) => ({ path, title, tab: 'settings', view: (ctx) => settingsView(ctx, pages, page), settings: page });
  return [
    route('/settings', 'Einstellungen', null),
    ...pages.map((p) => route(`/settings/${p.key}`, p.name, p)),
    // Unbekannte Unterseite: zurück zur Liste.
    { path: '/settings/:seite', title: 'Einstellungen', tab: 'settings', view: () => location.replace('#/settings') },
  ];
}

async function settingsView({ root, query, signal }, pages, page) {
  const me = await getMe();
  if (signal.aborted) return;
  if (page?.admin && !me.is_admin) { location.replace('#/settings'); return; }

  const draw = () => {
    const open = page ?? (wide.matches ? pages[0] : null);
    render(root, html`
      <div class="settings ${page ? 'settings--page' : ''}">
        <div class="settings-nav">
          ${open ? '' : html`<h1 class="section-title">Einstellungen</h1>`}
          <nav aria-label="Einstellungen"><ul class="list">${pages.filter((p) => !p.admin || me.is_admin).map((p) => html`
            <li><a class="list-row settings-row" href="#/settings/${p.key}" ${p === open ? html`aria-current="page"` : ''}>
              <span class="list-row-title">${p.name}</span><span class="settings-value" data-value="${p.key}">${p.value?.(me)}</span>
            </a></li>`)}</ul></nav>
        </div>
        ${open ? html`<div class="settings-detail">
          <a class="settings-back" href="#/settings"><span aria-hidden="true">←</span> Einstellungen</a>
          <h1 class="section-title">${open.name}</h1>
          <div class="stack" data-blocks></div>
        </div>` : ''}
      </div>`);
    if (open) for (const block of open.blocks) addBlock($('[data-blocks]', root), block, { me, signal });
  };
  draw();
  // Nur die Liste hängt von der Breite ab. Eine offene Unterseite behält beim Drehen ihre Eingaben.
  if (!page) wide.addEventListener('change', draw, { signal });
  addEventListener('kit:theme', () => {
    const look = pages.find((p) => p.key === 'darstellung');
    const el = $('[data-value="darstellung"]', root);
    if (el) el.textContent = look.value(me);
  }, { signal });

  const target = query.get('sec') && document.getElementById(query.get('sec'));
  if (target && root.contains(target)) {
    if (target.tagName === 'DETAILS') target.open = true;
    target.scrollIntoView({ block: 'start' });
  }
}

function addBlock(stack, block, ctx) {
  const el = document.createElement(block.fold ? 'details' : 'section');
  el.id = block.id;
  el.className = `panel ${block.fold ? 'fold' : 'stack'} ${block.desktop ? 'only-desktop' : ''}`;
  const hint = block.hint ? html`<p class="hint">${block.hint}</p>` : '';
  render(el, block.fold
    ? html`<summary class="fold-head"><h2 class="panel-title">${block.title}</h2></summary><div class="fold-body stack">${hint}<div data-body></div></div>`
    : html`<div class="stack stack--tight"><h2 class="panel-title">${block.title}</h2>${hint}</div><div data-body></div>`);
  stack.append(el);

  const body = $('[data-body]', el);
  const fill = async () => {
    try {
      await block.render(body, ctx);
    } catch (err) {
      if (ctx.signal.aborted) return;
      console.error(err);
      render(body, html`<div class="alert-box" role="alert"><span>${err?.message || 'Unbekannter Fehler'}</span><button type="button" class="btn" data-retry>Erneut versuchen</button></div>`);
      $('[data-retry]', body).addEventListener('click', fill);
    }
  };
  if (!block.fold) { fill(); return; }
  const onToggle = () => { if (el.open) { el.removeEventListener('toggle', onToggle); fill(); } };
  el.addEventListener('toggle', onToggle);
}

/** Schalter am Server speichern: wirkt sofort, springt bei einem Fehler zurück. */
export function bindSwitch(input, save) {
  input.addEventListener('change', async () => {
    const next = input.checked;
    input.disabled = true;
    try {
      await save(next);
      toast('Gespeichert.', { kind: 'ok' });
    } catch (err) {
      input.checked = !next;
      toast(err?.message || 'Das hat nicht geklappt.', { kind: 'error' });
    } finally {
      input.disabled = false;
      if (document.activeElement === document.body) input.focus();
    }
  });
}

/* Fertige Blöcke für die Pflichtseiten */

/** Konto: wer angemeldet ist, und Abmelden. Danach kommt nur noch deleteAccountBlock. */
export const sessionBlock = () => ({
  id: 'sec-abmelden', title: 'Anmeldung',
  render: (host, { me }) => render(host, html`
    <div class="row row--between">
      <span class="body-copy">Angemeldet als <strong>${nameOf(me)}</strong></span>
      ${hasLogin(me) ? html`<a class="btn btn--danger" href="${logoutUrl(me)}">Abmelden</a>` : html`<span class="meta-label">Läuft ohne Anmeldung</span>`}
    </div>`),
});

/** Konto: alles löschen, letzter Block der Seite. Am Server: delete_account_routes. */
export const deleteAccountBlock = () => ({
  id: 'sec-loeschen', title: 'Konto und Daten löschen', fold: true,
  hint: 'Löscht alles, was du hier gespeichert hast, sofort und endgültig. In alten Sicherungen bleibt es, bis neuere sie ersetzen. Deine Anmeldung bei anderen Diensten bleibt.',
  render: (host, { me }) => {
    render(host, html`<form class="stack">
      <div class="field"><label for="delete-name">Zur Bestätigung „${me.username}“ eintippen</label><input class="input" id="delete-name" required autocomplete="off" autocapitalize="off" spellcheck="false"></div>
      <div><button class="btn btn--danger" disabled>Konto und Daten löschen</button></div></form>`);
    const [input, btn] = [$('input', host), $('button', host)];
    input.addEventListener('input', () => { btn.disabled = input.value.trim() !== me.username; });
    $('form', host).addEventListener('submit', async (e) => {
      e.preventDefault();
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        await api.del('/api/me', { body: { username: input.value.trim() } });
      } catch (err) {
        btn.disabled = false;
        toast(err.message, { kind: 'error' });
        return;
      }
      await forgetDevice().catch((err) => console.warn('Aufräumen:', err));
      location.replace(hasLogin(me) ? logoutUrl(me) : '/');
    });
  },
});

/** Nach dem Löschen bleibt auch auf diesem Gerät nichts zurück. */
async function forgetDevice() {
  for (const key of Object.keys(localStorage)) if (key.startsWith('mh_')) localStorage.removeItem(key);
  const reg = await navigator.serviceWorker?.getRegistration();
  await (await reg?.pushManager?.getSubscription())?.unsubscribe();
  await reg?.unregister();
  if ('caches' in window) for (const key of await caches.keys()) await caches.delete(key);
}

/** Darstellung: Modus, Hintergrund und, wenn die App eine Seitenleiste hat, deren Seite. background: Optionen für renderBackgroundPicker. */
export const appearanceBlocks = ({ sidebar = false, background = {} } = {}) => [
  {
    id: 'sec-modus', title: 'Modus', hint: 'Gilt sofort und nur auf diesem Gerät. System folgt der Einstellung des Geräts.',
    render: (host) => { render(host, themeSwitch()); syncThemeButtons(); },
  },
  { id: 'sec-hintergrund', title: 'Hintergrund', render: (host) => renderBackgroundPicker(host, background) },
  ...(sidebar ? [{ id: 'sec-seitenleiste', title: 'Seitenleiste', hint: 'Gilt sofort und nur auf diesem Gerät.', desktop: true, render: sidebarChoice }] : []),
];

function sidebarChoice(host, { signal }) {
  render(host, html`
    <div class="stack">
      <label class="checkbox-row"><input type="checkbox" data-open><span>Eingeblendet</span></label>
      <div class="seg-group" role="group" aria-label="Seite der Seitenleiste"><button type="button" data-side="left">Links</button><button type="button" data-side="right">Rechts</button></div>
    </div>`);
  const sync = () => {
    const now = getSidebar();
    $('[data-open]', host).checked = now.open;
    for (const btn of host.querySelectorAll('[data-side]')) btn.setAttribute('aria-pressed', String(btn.dataset.side === now.side));
  };
  host.addEventListener('change', (e) => setSidebar({ open: e.target.checked }));
  host.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-side]');
    if (btn) setSidebar({ side: btn.dataset.side });
  });
  addEventListener('kit:sidebar', sync, { signal });
  sync();
}

/** Hilfe: Version, auf Wunsch mit Link zum Release. Gehört ans Ende der Seite. */
export const versionBlock = ({ releaseUrl = null } = {}) => ({
  id: 'sec-version', title: 'Version',
  render: (host, { me }) => render(host, releaseUrl
    ? html`<a class="btn" href="${releaseUrl(me.version)}" target="_blank" rel="noopener noreferrer">Version ${me.version} <span aria-hidden="true">↗</span></a>`
    : html`<p class="body-copy">Version ${me.version}</p>`),
});
export const versionValue = (me) => (me.version ? `Version ${me.version}` : '');

const megabytes = (bytes) => `${(bytes / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;

const moment = (iso) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Knopf eines Blocks: sperren, ausführen, neu zeichnen. */
function bindAction(host, { busy, work, done, redraw }) {
  const btn = $('[data-run]', host);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = busy;
    try {
      await work();
      toast(done, { kind: 'ok' });
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
    if (!btn.isConnected) return;
    await redraw();
    $('[data-run]', host)?.focus();
  });
}

/** Verwaltung: Sicherungen vor Updates, aus der Nacht und von Hand, zum Herunterladen. */
export const backupsBlock = () => ({
  id: 'sec-sicherungen', title: 'Sicherungen', hint: 'Entstehen vor jedem Update der Datenbank und mit den nächtlichen Aufgaben. Jede wird nach dem Schreiben geprüft. Bewahre ab und zu eine an einem anderen Ort auf.',
  render: async function draw(host, ctx) {
    const files = await api.get('/api/admin/backups', { signal: ctx.signal });
    render(host, html`<div class="stack">${files.length
      ? html`<ul class="list">${files.map((f) => html`<li class="list-row"><span class="grow"><span class="body-copy">${moment(f.created_at)}</span><br><span class="meta-label">${f.name}, ${megabytes(f.bytes)}</span></span>
        <a class="btn" href="/api/admin/backups/${encodeURIComponent(f.name)}" download aria-label="${f.name} herunterladen">Laden</a></li>`)}</ul>`
      : html`<p class="body-copy">Noch keine Sicherung.</p>`}
      <div><button type="button" class="btn" data-run>Jetzt sichern</button></div></div>`);
    bindAction(host, { busy: 'Wird gesichert …', work: () => api.post('/api/admin/backups'), done: 'Gesichert und geprüft.', redraw: () => draw(host, ctx) });
  },
});

/** Verwaltung: Stand der nächtlichen Aufgaben. Braucht am Server die Routen von Nightly. */
export const jobsBlock = () => ({
  id: 'sec-aufgaben', title: 'Nächtliche Aufgaben', hint: 'War der Server nachts aus, holt er sie nach dem Start nach.',
  render: async function draw(host, ctx) {
    const { time, jobs } = await api.get('/api/admin/jobs', { signal: ctx.signal });
    render(host, html`<div class="stack">
      <p class="body-copy">${time ? `Jede Nacht um ${time} Uhr.` : 'Ausgeschaltet. Es entsteht keine tägliche Sicherung.'}</p>
      <ul class="list">${jobs.map((j) => html`<li class="list-row"><span class="grow"><span class="list-row-title">${j.name}</span><br>
        <span class="meta-label">${j.success_at ? `Zuletzt erledigt ${moment(j.success_at)}` : 'Noch nicht gelaufen'}${j.failed ? '. Der Grund steht im Log.' : ''}</span></span>
        ${j.failed ? html`<span class="badge badge--stopped">Fehler</span>` : ''}</li>`)}</ul>
      <div><button type="button" class="btn" data-run>Jetzt ausführen</button></div></div>`);
    bindAction(host, { busy: 'Läuft …', work: () => api.post('/api/admin/jobs/run'), done: 'Aufgaben ausgeführt.', redraw: () => draw(host, ctx) });
  },
});
