// Benachrichtigungen: eigene Seite in den Einstellungen und Abgleich beim Start. Am Server: Feature `notify`,
// Notify::routes(). Im Service Worker der App: push: true.
import { getMe } from './account.js';
import { api } from './api.js';
import { $, html, render } from './dom.js';
import { bindSwitch } from './settings.js';
import { toast } from './ui.js';

const KEY = 'mh_push'; // { user, id }: wem dieses Gerät gehört
const URL_ALL = '/api/notify';
const base64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
/** Dieselbe Kennung, die der Server aus der Adresse bildet. */
const idOf = async (sub) => base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint)));
const remember = (value) => { try { if (value) localStorage.setItem(KEY, JSON.stringify(value)); else localStorage.removeItem(KEY); } catch { /* dann ohne Abgleich */ } };
const remembered = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };

async function registration() {
  if (!('serviceWorker' in navigator && 'PushManager' in window)) return null;
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}
const subscription = async () => (await registration())?.pushManager.getSubscription() ?? null;

function deviceName() {
  const ua = navigator.userAgent;
  const device = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Mac/, 'Mac'], [/Windows/, 'Windows'], [/Linux/, 'Linux']].find(([re]) => re.test(ua))?.[1] ?? 'Gerät';
  const browser = [[/Edg/, 'Edge'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']].find(([re]) => re.test(ua))?.[1];
  return browser ? `${device}, ${browser}` : device;
}

async function register(sub, user) {
  const { endpoint, keys } = sub.toJSON();
  await api.post(`${URL_ALL}/devices`, { name: deviceName(), endpoint, keys });
  remember({ user, id: await idOf(sub) });
}

async function enable(pushKey, user) {
  // Zuerst fragen: Safari erlaubt das nur direkt nach dem Tippen.
  if (await Notification.requestPermission() !== 'granted') throw new Error('Der Browser erlaubt keine Benachrichtigungen. Ändere das in seinen Einstellungen für diese Seite.');
  const { pushManager } = await registration();
  const options = { userVisibleOnly: true, applicationServerKey: bytes(pushKey) };
  let sub;
  try {
    sub = await pushManager.subscribe(options);
  } catch (err) {
    // Noch mit einem alten Schlüssel des Servers angemeldet: abmelden und neu.
    const old = err.name === 'InvalidStateError' && await pushManager.getSubscription();
    if (!old) throw new Error('Der Push-Dienst des Browsers antwortet nicht. Versuch es später noch einmal.');
    await old.unsubscribe();
    sub = await pushManager.subscribe(options);
  }
  await register(sub, user);
}

async function disablePush() {
  await (await subscription())?.unsubscribe();
  remember(null);
}

/** Einmal beim Start: Ist jemand anderes angemeldet oder das Gerät entfernt, kommt hier nichts mehr an. */
export async function initNotify() {
  try {
    const sub = await subscription();
    if (!sub) return;
    const [me, { devices }] = await Promise.all([getMe(), api.get(URL_ALL, { cache: 'no-store' })]);
    const [known, id] = [remembered(), await idOf(sub)];
    if (devices.some((d) => d.id === id)) { remember({ user: me.username, id }); return; }
    // Der Push-Dienst hat die Adresse gewechselt: neu melden. Sonst gehört das Gerät nicht mehr dazu.
    if (known?.user === me.username && known.id !== id) await register(sub, me.username);
    else await disablePush();
  } catch (err) {
    console.warn('Benachrichtigungen:', err); // Offline: Beim nächsten Start noch einmal.
  }
}

const day = (seconds) => new Date(seconds * 1000).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });

/** Knopf mit Sperre und Meldung. work darf eine Meldung für den Erfolg zurückgeben. */
function onPress(host, selector, work) {
  for (const btn of host.querySelectorAll(selector)) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const text = await work(btn);
        if (text) toast(text, { kind: 'ok' });
      } catch (err) {
        toast(err.message, { kind: 'error' });
      } finally {
        btn.disabled = false;
      }
    });
  }
}

const deviceBlock = {
  id: 'sec-geraete', title: 'Auf diesem Gerät', hint: 'Kommt an, auch wenn die App geschlossen ist.',
  render: async function draw(host, ctx) {
    const [state, reg, sub] = await Promise.all([api.get(URL_ALL, { signal: ctx.signal }), registration(), subscription()]);
    const here = sub && await idOf(sub);
    const on = state.devices.some((d) => d.id === here);
    const again = async () => { await draw(host, ctx); $('button', host)?.focus(); };
    render(host, html`<div class="stack">
      ${reg ? html`<div class="row"><button type="button" class="btn" data-toggle>${on ? 'Ausschalten' : 'Einschalten'}</button>
        <button type="button" class="btn" data-test>Test senden</button></div>`
    : html`<p class="body-copy">Dieser Browser kann das hier nicht. Am iPhone geht es nur, wenn die App auf dem Home-Bildschirm liegt: Teilen, dann „Zum Home-Bildschirm“.</p>
        <div><button type="button" class="btn" data-test>Test senden</button></div>`}
      ${state.devices.length ? html`<ul class="list" aria-label="Angemeldete Geräte">${state.devices.map((d) => html`<li class="list-row"><span class="grow"><span class="list-row-title">${d.name}${d.id === here ? ' (dieses Gerät)' : ''}</span><br><span class="meta-label">Seit ${day(d.created_at)}</span></span>
        <button type="button" class="btn btn--danger" data-id="${d.id}" aria-label="${d.name} entfernen">Entfernen</button></li>`)}</ul>` : ''}</div>`);
    onPress(host, '[data-toggle]', async () => {
      if (on) {
        await api.del(`${URL_ALL}/devices/${here}`);
        await disablePush();
      } else {
        await enable(state.push_key, ctx.me.username);
      }
      await again();
      return on ? 'Ausgeschaltet.' : 'Eingeschaltet.';
    });
    onPress(host, '[data-id]', async ({ dataset }) => {
      await api.del(`${URL_ALL}/devices/${dataset.id}`);
      if (dataset.id === here) await disablePush();
      await again();
    });
    onPress(host, '[data-test]', async () => {
      const { sent, failed } = await api.post(`${URL_ALL}/test`);
      if (!sent) throw new Error(failed ? 'Der Test kam nicht an. Prüfe die Angaben.' : 'Es ist noch kein Gerät und kein ntfy eingerichtet.');
      return failed ? 'Gesendet, aber nicht überall angekommen.' : 'Gesendet.';
    });
  },
};

/** Themen und Ruhezeit speichert der Server zusammen. Der andere Teil kommt frisch von dort. */
async function save(change) {
  const { kinds, quiet_from, quiet_to } = await api.get(URL_ALL, { cache: 'no-store' });
  await api.put(URL_ALL, { muted: kinds.filter((k) => !k.on).map((k) => k.key), quiet_from, quiet_to, ...change });
}

const kindsBlock = {
  id: 'sec-themen', title: 'Themen',
  render: async (host, { signal }) => {
    const { kinds } = await api.get(URL_ALL, { signal });
    render(host, html`${kinds.map((k) => html`<label class="checkbox-row"><input type="checkbox" value="${k.key}" ${k.on ? html`checked` : ''}><span>${k.label}</span></label>`)}`);
    const inputs = [...host.querySelectorAll('input')];
    for (const input of inputs) bindSwitch(input, () => save({ muted: inputs.filter((i) => !i.checked).map((i) => i.value) }));
  },
};

const quietBlock = {
  id: 'sec-ruhezeit', title: 'Ruhezeit', hint: 'Was in dieser Zeit anfällt, kommt gesammelt danach.',
  render: async (host, { signal }) => {
    const { quiet_from: from, quiet_to: to } = await api.get(URL_ALL, { signal });
    render(host, html`<div class="stack"><label class="checkbox-row"><input type="checkbox" ${from ? html`checked` : ''}><span>Eingeschaltet</span></label>
      <div class="form-grid" data-times><div class="field"><label for="quiet-from">Von</label><input class="input" type="time" id="quiet-from" value="${from || '22:00'}"></div>
      <div class="field"><label for="quiet-to">Bis</label><input class="input" type="time" id="quiet-to" value="${to || '07:00'}"></div></div></div>`);
    const [on, start, end] = host.querySelectorAll('input');
    const show = () => { $('[data-times]', host).hidden = !on.checked; };
    show();
    bindSwitch(on, async (next) => {
      await save(next ? { quiet_from: start.value, quiet_to: end.value } : { quiet_from: null, quiet_to: null });
      show();
    });
    for (const input of [start, end]) {
      input.addEventListener('change', async () => {
        if (!start.value || !end.value) return; // Noch nicht fertig getippt.
        try {
          await save({ quiet_from: start.value, quiet_to: end.value });
          toast('Gespeichert.', { kind: 'ok' });
        } catch (err) { toast(err.message, { kind: 'error' }); }
      });
    }
  },
};

const ntfyBlock = {
  id: 'sec-ntfy', title: 'ntfy', fold: true, hint: 'Alternative über die App ntfy, auch auf einem eigenen Server. Wer das Thema kennt, kann mitlesen: Nimm ein zufälliges oder einen Server mit Zugang.',
  render: async function draw(host, ctx) {
    const { ntfy } = await api.get(URL_ALL, { signal: ctx.signal });
    render(host, html`<form class="stack">
      <div class="field"><label for="ntfy-server">Server</label><input class="input" type="url" id="ntfy-server" required value="${ntfy.server}"></div>
      <div class="field"><label for="ntfy-topic">Thema</label><input class="input" id="ntfy-topic" required maxlength="64" autocomplete="off" autocapitalize="off" value="${ntfy.topic ?? base64url(crypto.getRandomValues(new Uint8Array(15)))}"></div>
      <div class="field"><label for="ntfy-token">Zugang (Token), falls nötig</label><input class="input" type="password" id="ntfy-token" autocomplete="off" placeholder="${ntfy.has_token ? 'Gespeichert, leer lassen zum Behalten' : ''}"></div>
      <div class="form-actions">${ntfy.topic ? html`<button type="button" class="btn btn--danger" data-off>Ausschalten</button>` : ''}<button type="submit" class="btn">Speichern</button></div></form>`);
    const put = (body) => api.put(`${URL_ALL}/ntfy`, body);
    $('form', host).addEventListener('submit', async (e) => {
      e.preventDefault();
      const token = $('#ntfy-token', host).value;
      try {
        await put({ server: $('#ntfy-server', host).value, topic: $('#ntfy-topic', host).value, ...(token && { token }) });
        toast('Gespeichert. Abonniere das Thema jetzt in der App ntfy.', { kind: 'ok' });
        await draw(host, ctx);
      } catch (err) { toast(err.message, { kind: 'error' }); }
    });
    onPress(host, '[data-off]', async () => {
      await put({ server: '', topic: '' });
      await draw(host, ctx);
      return 'ntfy ausgeschaltet.';
    });
  },
};

/** Seite für settingsRoutes({ more: [notifyPage()] }). */
export const notifyPage = () => ({ key: 'benachrichtigungen', name: 'Benachrichtigungen', blocks: [deviceBlock, kindsBlock, quietBlock, ntfyBlock] });
