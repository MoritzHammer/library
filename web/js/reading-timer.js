// Lese-Timer (T86-Erweiterung): der laufende Timer liegt auf dem Server. Diese Datei zeigt ihn als
// Leiste unter dem Header, liefert Start-Knöpfe für Buchseite und Reader, den Stoppdialog und den
// Inhalt des Widgets „Lese-Timer“. Die Anzeige rechnet mit der Serverzeit, ohne pro Sekunde abzufragen.

import { api, ApiError } from './api.js';
import { esc, openModal, closeModal, toast } from './ui.js';

const LONG_RUNNING_SECS = 4 * 3600;
const MAX_MINUTES = 1440;

// Zustand: der Server-Timer (oder null) und die Serverzeit zum Empfangszeitpunkt.
const state = { timer: null, serverNowMs: 0, receivedAt: 0, loaded: false };
const subscribers = new Set();
let initDone = false;

function offline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** Aktuelle Serverzeit in ms, aus der Antwort fortgeschrieben (Uhr des Geräts spielt keine Rolle). */
function serverNow() {
  return state.serverNowMs + (Date.now() - state.receivedAt);
}

/** Aktive Sekunden: Zeit seit dem Start ohne Pausen. Eine laufende Pause zählt nicht mit. */
export function elapsedSecs(timer = state.timer) {
  if (!timer) return 0;
  const started = Date.parse(timer.started_at);
  const end = timer.paused && timer.paused_at ? Date.parse(timer.paused_at) : serverNow();
  return Math.max(0, Math.floor((end - started) / 1000) - (timer.paused_secs || 0));
}

/** Kurze Anzeige: unter einer Stunde mm:ss, sonst h:mm. */
export function formatClock(secs) {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function shortTitle(title, max = 42) {
  const t = String(title || '').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function setTimer(timer) {
  state.timer = timer || null;
  state.receivedAt = Date.now();
  if (timer) state.serverNowMs = Date.parse(timer.server_now);
  state.loaded = true;
}

function subscribe(paint) {
  subscribers.add(paint);
  paint();
}

/** Malt alle registrierten Teile neu. Nicht mehr im DOM befindliche Teile fallen heraus. */
function notify() {
  for (const paint of [...subscribers]) {
    if (paint() === false) subscribers.delete(paint);
  }
}

/** Lädt den Timer vom Server. Bei Fehler (z. B. offline) bleibt die Anzeige ohne Timer. */
export async function refreshTimer() {
  try {
    const res = await api.getTimer();
    setTimer(res?.timer || null);
  } catch {
    if (offline()) setTimer(state.timer); // Offline den letzten Stand behalten
    else setTimer(null);
  }
  notify();
  return state.timer;
}

function errorMessage(err) {
  if (err instanceof ApiError) return err.message;
  if (offline()) return 'Du bist offline. Der Timer lässt sich erst wieder online steuern.';
  return 'Das hat nicht geklappt. Bitte gleich noch einmal versuchen.';
}

/** Zeigt den Ticker: aktualisiert nur den Text der Uhren, nie live für Screenreader. */
function tick() {
  if (!state.timer || document.hidden) return;
  const text = formatClock(elapsedSecs());
  for (const el of document.querySelectorAll('[data-timer-clock]')) {
    if (el.textContent !== text) el.textContent = text;
  }
}

// ─── Aktionen ───

async function runAction(action) {
  try {
    const res = await api.timerAction(action);
    setTimer(res?.timer || null);
    notify();
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

/** Startet einen Timer für ein Buch. Gibt `true` zurück, wenn er läuft. */
export async function startTimer(bookId) {
  if (offline()) {
    toast('Du bist offline. Der Timer startet erst wieder online.', 'error');
    return false;
  }
  try {
    const res = await api.startTimer(bookId);
    setTimer(res?.timer || null);
    notify();
    return Boolean(state.timer);
  } catch (err) {
    toast(errorMessage(err), 'error');
    await refreshTimer();
    return false;
  }
}

function openStopDialog() {
  const t = state.timer;
  if (!t) return;
  const longRun = Boolean(t.long_running);
  const minutesPrefill = !longRun && Math.floor(elapsedSecs() / 60) >= 1 ? String(Math.floor(elapsedSecs() / 60)) : '';
  const maxPage = t.page_count ? ` (von ${t.page_count})` : '';

  openModal('Lesezeit speichern', (body) => {
    body.innerHTML = `
      <form id="rt-stop-form" class="rt-form" novalidate>
        <p class="meta-label">${esc(shortTitle(t.book_title, 80))}</p>
        ${longRun ? '<p class="rt-hint">Der Timer lief über 4 Stunden. Bitte die echten Minuten eintragen.</p>' : ''}
        <div class="field">
          <label for="rt-minutes">Minuten gelesen</label>
          <input id="rt-minutes" class="input" type="number" inputmode="numeric" min="1" max="${MAX_MINUTES}" step="1" value="${esc(minutesPrefill)}" required />
        </div>
        <div class="field">
          <label for="rt-until">Gelesen bis Seite${esc(maxPage)}</label>
          <input id="rt-until" class="input" type="number" inputmode="numeric" min="0" ${t.page_count ? `max="${Number(t.page_count)}"` : ''} value="${esc(t.current_page ?? '')}" placeholder="optional" />
        </div>
        <p class="rt-error" id="rt-error" role="alert" hidden></p>
        <div class="form-actions">
          <button type="submit" class="btn btn--primary" id="rt-save">Speichern</button>
          <button type="button" class="btn btn--danger" id="rt-discard" title="Timer verwerfen, ohne etwas zu speichern">Verwerfen</button>
        </div>
      </form>`;

    const form = body.querySelector('#rt-stop-form');
    const errEl = body.querySelector('#rt-error');
    const showError = (msg) => {
      errEl.textContent = msg;
      errEl.hidden = false;
    };

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const minutesRaw = body.querySelector('#rt-minutes').value.trim();
      const minutes = Number(minutesRaw);
      if (!minutesRaw || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) {
        showError(`Bitte 1 bis ${MAX_MINUTES} Minuten angeben.`);
        return;
      }
      const untilRaw = body.querySelector('#rt-until').value.trim();
      const payload = { minutes };
      if (untilRaw !== '') {
        const until = Number(untilRaw);
        if (!Number.isInteger(until) || until < 0) {
          showError('Die Seite muss eine ganze Zahl ab 0 sein.');
          return;
        }
        const current = Number(state.timer?.current_page ?? 0);
        if (until < current) {
          showError(`Die Seite liegt vor dem aktuellen Stand (S. ${current}).`);
          return;
        }
        payload.until_page = until;
      }
      const saveBtn = body.querySelector('#rt-save');
      saveBtn.disabled = true;
      try {
        const res = await api.stopTimer(payload);
        closeModal();
        toast(res.message || 'Lesezeit gespeichert.', 'ok');
        await refreshTimer();
      } catch (err) {
        saveBtn.disabled = false;
        showError(errorMessage(err));
      }
    });

    body.querySelector('#rt-discard').addEventListener('click', async () => {
      try {
        await api.discardTimer();
        closeModal();
        toast('Timer verworfen. Nichts gespeichert.', 'info');
        await refreshTimer();
      } catch (err) {
        showError(errorMessage(err));
      }
    });

    // Fokus auf das Minutenfeld, damit der Dialog direkt bedienbar ist.
    queueMicrotask(() => body.querySelector('#rt-minutes')?.focus());
  });
}

// ─── Leiste unter dem Header ───

function stripKey(t) {
  return `${t.book_id}|${t.paused ? 'p' : 'r'}|${offline() ? 'off' : 'on'}`;
}

function paintStrip() {
  const el = document.getElementById('reading-timer-strip');
  if (!el) return false;
  const t = state.timer;
  if (!t) {
    el.hidden = true;
    el.innerHTML = '';
    el.removeAttribute('data-key');
    return true;
  }
  el.hidden = false;
  const key = stripKey(t);
  if (el.dataset.key !== key) {
    // Nur bei Änderung neu aufbauen, damit der Fokus auf Knöpfen erhalten bleibt.
    el.dataset.key = key;
    el.innerHTML = `
      <div class="wrap reading-timer-inner">
        <div class="rt-info">
          <span class="rt-label meta-label">${t.paused ? 'Pause' : 'Lese-Timer läuft'}</span>
          <a href="#/book/${esc(t.book_id)}" class="rt-title" title="${esc(t.book_title)}">${esc(shortTitle(t.book_title))}</a>
        </div>
        <span class="rt-clock" role="timer" data-timer-clock aria-label="Lesezeit">${formatClock(elapsedSecs())}</span>
        <div class="rt-actions">
          <button type="button" class="btn btn--outline btn--sm" data-rt="${t.paused ? 'resume' : 'pause'}" ${offline() ? 'disabled' : ''}>${t.paused ? 'Weiter' : 'Pause'}</button>
          <button type="button" class="btn btn--primary btn--sm" data-rt="stop" ${offline() ? 'disabled' : ''}>Stoppen</button>
        </div>
      </div>`;
  } else {
    el.querySelector('[data-timer-clock]').textContent = formatClock(elapsedSecs());
  }
  return true;
}

function onStripClick(e) {
  const btn = e.target.closest('[data-rt]');
  if (!btn || btn.disabled) return;
  const action = btn.dataset.rt;
  if (action === 'stop') openStopDialog();
  else runAction(action);
}

// ─── Start-Knopf (Buchseite, Reader) ───

/**
 * Macht einen Knopf zum Lese-Timer: „Lesen starten“, oder „Lesezeit beenden“, wenn der Timer
 * für genau dieses Buch läuft. Läuft ein Timer für ein anderes Buch, ist er deaktiviert.
 */
export function mountTimerButton(btn, { bookId, startLabel = 'Lesen starten' } = {}) {
  if (!btn) return;
  const hint = document.createElement('span');
  hint.className = 'meta-label rt-hint';
  hint.hidden = true;
  btn.after(hint);

  const paint = () => {
    if (!btn.isConnected) return false;
    const t = state.timer;
    const same = Boolean(t && t.book_id === bookId);
    const other = Boolean(t && !same);
    btn.textContent = same ? 'Lesezeit beenden' : startLabel;
    btn.dataset.mode = same ? 'stop' : 'start';
    btn.disabled = other || offline();
    if (other) {
      hint.textContent = `Für „${shortTitle(t.book_title, 60)}“ läuft schon ein Timer.`;
      hint.hidden = false;
    } else if (offline()) {
      hint.textContent = 'Offline nicht möglich.';
      hint.hidden = false;
    } else {
      hint.hidden = true;
    }
    return true;
  };

  btn.addEventListener('click', async () => {
    if (btn.dataset.mode === 'stop') {
      openStopDialog();
      return;
    }
    btn.disabled = true;
    const ok = await startTimer(bookId);
    if (!ok) btn.disabled = false;
    paint();
    if (ok) toast('Lesen läuft. Oben siehst du den Timer.', 'ok');
  });

  subscribe(paint);
  refreshTimer();
}

// ─── Widget „Lese-Timer“ ───

/** Inhalt des Widgets: läuft ein Timer, Uhr und Knöpfe; sonst das zuletzt gelesene Buch zum Starten. */
export function mountTimerWidget(host, { suggestion } = {}) {
  if (!host) return;
  const paint = () => {
    if (!host.isConnected) return false;
    const t = state.timer;
    if (t) {
      const key = `run|${t.book_id}|${t.paused ? 'p' : 'r'}|${offline() ? 'off' : 'on'}`;
      if (host.dataset.key !== key) {
        host.dataset.key = key;
        host.innerHTML = `
          <div class="rt-widget">
            <span class="meta-label">${t.paused ? 'Pause' : 'Läuft gerade'}</span>
            <a href="#/book/${esc(t.book_id)}" class="rt-title" title="${esc(t.book_title)}">${esc(shortTitle(t.book_title, 36))}</a>
            <span class="rt-clock" role="timer" data-timer-clock aria-label="Lesezeit">${formatClock(elapsedSecs())}</span>
            <div class="rt-actions">
              <button type="button" class="btn btn--outline btn--sm" data-rt="${t.paused ? 'resume' : 'pause'}" ${offline() ? 'disabled' : ''}>${t.paused ? 'Weiter' : 'Pause'}</button>
              <button type="button" class="btn btn--primary btn--sm" data-rt="stop" ${offline() ? 'disabled' : ''}>Stoppen</button>
            </div>
          </div>`;
      } else {
        host.querySelector('[data-timer-clock]').textContent = formatClock(elapsedSecs());
      }
      return true;
    }
    const key = `idle|${suggestion?.id || ''}|${offline() ? 'off' : 'on'}`;
    if (host.dataset.key === key) return true;
    host.dataset.key = key;
    if (!suggestion) {
      host.innerHTML = '<p class="dash-w-empty meta-label">Noch kein Buch zum Lesen. Öffne ein Buch und tippe auf „Lesen starten“.</p>';
    } else {
      host.innerHTML = `
        <div class="rt-widget">
          <span class="meta-label">Zuletzt gelesen</span>
          <a href="#/book/${esc(suggestion.id)}" class="rt-title" title="${esc(suggestion.title)}">${esc(shortTitle(suggestion.title, 36))}</a>
          <div class="rt-actions">
            <button type="button" class="btn btn--outline btn--sm" data-rt-start="${esc(suggestion.id)}" ${offline() ? 'disabled' : ''}>Lesen starten</button>
          </div>
          ${offline() ? '<span class="meta-label rt-hint">Offline nicht möglich.</span>' : ''}
        </div>`;
    }
    return true;
  };

  host.addEventListener('click', (e) => {
    const start = e.target.closest('[data-rt-start]');
    if (start && !start.disabled) {
      start.disabled = true;
      startTimer(start.dataset.rtStart).then(() => notify());
      return;
    }
    onStripClick(e);
  });

  subscribe(paint);
  refreshTimer();
}

// ─── Einmalige Einrichtung nach dem Login ───

export function initReadingTimer() {
  if (initDone) return;
  initDone = true;
  const strip = document.getElementById('reading-timer-strip');
  if (strip) {
    strip.addEventListener('click', onStripClick);
    subscribe(paintStrip);
  }
  window.addEventListener('hashchange', () => { refreshTimer(); });
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshTimer();
  });
  setInterval(tick, 1000);
  refreshTimer();
}
