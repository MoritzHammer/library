// App-Sperre mit Face ID, Fingerabdruck oder Gerätecode (WebAuthn). Schützt vor fremden Blicken auf einem
// entsperrten Gerät. Sie wird nur hier geprüft und ersetzt nicht die Anmeldung am Server.
import { $, html, render } from './dom.js';
import { nameOf } from './account.js';
import { toast } from './ui.js';

const KEY = 'mh_lock'; // { id, delay }, gelesen auch von theme-boot.js
const SEEN = 'mh_lock_seen';
const DELAYS = [[0, 'Sofort'], [60, '1 Min.'], [300, '5 Min.'], [900, '15 Min.']];
const root = document.documentElement;
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const toText = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function read() { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } }
function seen() { try { localStorage.setItem(SEEN, String(Date.now())); } catch { /* dann wird öfter gesperrt */ } }

let asking = false;
let waiting = [];
const isLocked = () => root.classList.contains('is-locked');

/** Wartet, bis die App offen ist, zum Beispiel bevor ein Dialog von selbst erscheint. */
export const whenUnlocked = () => (isLocked() ? new Promise((r) => { waiting.push(r); }) : Promise.resolve());

async function supported() {
  try { return isSecureContext && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; }
}

async function verify() {
  asking = true; // Die Abfrage schickt die Seite kurz in den Hintergrund. Das darf nicht noch einmal sperren.
  try {
    await navigator.credentials.get({ publicKey: { challenge: random(32), allowCredentials: [{ type: 'public-key', id: toBytes(read().id), transports: ['internal'] }], userVerification: 'required', timeout: 60_000 } });
    seen();
  } finally {
    setTimeout(() => { asking = false; }, 1500);
  }
}

function show() {
  if ($('.lock')) return;
  const before = document.activeElement;
  root.classList.add('is-locked');
  const el = document.createElement('div');
  el.className = 'lock';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-labelledby', 'lock-title');
  render(el, html`<div class="stack">
    <h2 class="section-title" id="lock-title">Gesperrt</h2>
    <p class="body-copy" role="status">Entsperre mit Face ID, Fingerabdruck oder Gerätecode.</p>
    <div><button type="button" class="btn btn--primary">Entsperren</button></div>
    <p class="hint">Klappt es nicht mehr? Lösche in den Einstellungen des Browsers die Daten dieser Seite und melde dich neu an.</p></div>`);
  document.body.append(el);
  const btn = $('button', el);
  const unlock = async () => {
    btn.disabled = true;
    try {
      await verify();
    } catch (err) {
      btn.disabled = false;
      $('[role="status"]', el).textContent = err.name === 'NotAllowedError' ? 'Nicht bestätigt. Versuch es noch einmal.' : 'Das hat nicht geklappt. Versuch es noch einmal.';
      btn.focus();
      return;
    }
    el.remove();
    root.classList.remove('is-locked');
    // Erst sichtbar, dann ansprechbar.
    setTimeout(() => { if (before instanceof HTMLElement && before.isConnected) before.focus(); }, 50);
    for (const go of waiting.splice(0)) go();
  };
  btn.addEventListener('click', unlock);
  btn.focus();
  // Im Hintergrund fragt das Gerät nicht. Der Knopf bleibt für später.
  if (!document.hidden) unlock();
}

/** Läuft in initShell(). Sperrt beim Start und nach einer Pause im Hintergrund. */
export function initLock() {
  // Verdeckte Tastenbefehle sollen auch nicht wirken.
  addEventListener('keydown', (e) => {
    if (isLocked() && !['Tab', 'Enter', ' '].includes(e.key)) e.stopImmediatePropagation();
  }, { capture: true });
  let left = 0;
  document.addEventListener('visibilitychange', () => {
    const lock = read();
    if (!lock || asking) return;
    if (document.hidden) {
      if (isLocked()) return;
      left = Date.now();
      seen();
      if (lock.delay === 0) show();
    } else if (isLocked() || Date.now() - left >= lock.delay * 1000) {
      show();
    }
  });
  if (isLocked()) show();
}

/** Block für „Konto“: gilt nur auf diesem Gerät. */
export const lockBlock = () => ({
  id: 'sec-sperre', title: 'App-Sperre', hint: 'Fragt beim Öffnen nach Face ID, Fingerabdruck oder Gerätecode. Gilt nur auf diesem Gerät und ersetzt nicht die Anmeldung.',
  render: async function draw(host, ctx) {
    const lock = read();
    if (!lock && !await supported()) {
      render(host, html`<p class="body-copy">Dieses Gerät oder dieser Browser bietet das nicht an.</p>`);
      return;
    }
    render(host, html`<div class="stack">
      <label class="checkbox-row"><input type="checkbox"><span>Eingeschaltet</span></label>
      ${lock ? html`<div class="field"><span class="meta-label" id="lock-delay">Sperren nach</span>
        <div class="seg-group" role="group" aria-labelledby="lock-delay">${DELAYS.map(([s, name]) => html`<button type="button" data-delay="${s}" aria-pressed="${s === lock.delay}">${name}</button>`)}</div></div>` : ''}</div>`);
    const input = $('input', host);
    input.checked = Boolean(lock);
    input.addEventListener('change', async () => {
      input.disabled = true;
      try {
        if (lock) {
          await verify();
          localStorage.removeItem(KEY);
        } else {
          const made = await navigator.credentials.create({ publicKey: {
            challenge: random(32), rp: { name: document.title }, user: { id: random(16), name: nameOf(ctx.me), displayName: nameOf(ctx.me) },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
            authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60_000,
          } });
          localStorage.setItem(KEY, JSON.stringify({ id: toText(made.rawId), delay: 300 }));
          seen();
        }
        toast(lock ? 'Sperre ausgeschaltet.' : 'Sperre eingeschaltet.', { kind: 'ok' });
      } catch (err) {
        toast(err.name === 'NotAllowedError' ? 'Nicht bestätigt. Es bleibt, wie es war.' : 'Das hat nicht geklappt.', { kind: 'error' });
      }
      await draw(host, ctx);
      $('input', host)?.focus();
    });
    host.onclick = (e) => {
      const btn = e.target.closest('[data-delay]');
      if (!btn) return;
      localStorage.setItem(KEY, JSON.stringify({ ...read(), delay: Number(btn.dataset.delay) }));
      for (const b of host.querySelectorAll('[data-delay]')) b.setAttribute('aria-pressed', String(b === btn));
    };
  },
});
