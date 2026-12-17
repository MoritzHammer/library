import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const YEAR = new Date().getFullYear();

// Serverzustand für einen Nutzer: abgeschlossen (done), übersprungen (skipped) oder offen.
// `ctl.failOnboarding` lässt /api/me/onboarding scheitern; der Test kann es zur Laufzeit umschalten.
async function newUser(page, { done = false, skipped = false, admin = false, failSettings = false, failOnboarding = false } = {}) {
  const calls = { settings: [], onboarding: [], goal: [] };
  const ctl = { failOnboarding };
  const model = { completed: done, skipped, at: done ? '2026-12-17T08:00:00Z' : null, tour: true };
  const meBody = () => ({
    ...fx.me,
    is_admin: admin,
    open_public_requests: 0,
    features: {},
    onboarding_done: model.completed || model.skipped,
    onboarding_state: model.completed ? 'erledigt' : (model.skipped ? 'uebersprungen' : 'offen'),
    onboarding_at: model.at,
    tour_done: model.tour,
  });
  await page.route('**/api/me', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(meBody()),
  }));
  await page.route('**/api/me/settings', (route) => {
    calls.settings.push(route.request().postDataJSON());
    if (failSettings) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Serverfehler' }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.route('**/api/me/onboarding', (route) => {
    const body = route.request().postDataJSON();
    calls.onboarding.push(body);
    if (ctl.failOnboarding) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Serverfehler' }) });
    if (body.onboarding_done !== undefined) {
      model.completed = body.onboarding_done;
      model.at = body.onboarding_done ? '2026-12-17T08:00:00Z' : null;
      if (body.onboarding_done) model.skipped = false;
    }
    if (body.skipped !== undefined) model.skipped = body.skipped;
    if (body.tour_done !== undefined) model.tour = body.tour_done;
    const me = meBody();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ onboarding_done: me.onboarding_done, onboarding_state: me.onboarding_state, onboarding_at: me.onboarding_at, tour_done: me.tour_done }),
    });
  });
  await page.route(`**/api/goals/${YEAR}`, (route) => {
    calls.goal.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  return { calls, ctl, model };
}

const eyebrow = (page) => page.locator('.onb-eyebrow');

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Einrichtung beim ersten Login (T87, Umbau)', () => {
  test('erster Schritt bietet drei Wege; Später speichert nichts am Server', async ({ page }) => {
    const { calls } = await newUser(page);
    await page.goto('/app#/');
    const wizard = page.locator('.onb');
    await expect(wizard).toBeVisible();
    await expect(eyebrow(page)).toContainText('Schritt 1 von 6');
    await expect(page.locator('#onb-next')).toHaveText('Einrichtung starten');
    await expect(page.locator('#onb-later0')).toHaveText('Später');
    await expect(page.locator('#onb-never0')).toHaveText('Nicht mehr anzeigen');
    await page.locator('#onb-later0').click();
    await expect(wizard).toHaveCount(0);
    expect(calls.onboarding).toEqual([]);
    await page.reload();
    await expect(page.locator('h1.section-title').first()).toBeVisible();
    await expect(page.locator('.onb')).toHaveCount(0);
    await expect(page.locator('#onb-resume')).toHaveCount(0);
  });

  test('Esc wirkt wie Später und speichert nichts', async ({ page }) => {
    const { calls } = await newUser(page);
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.onb')).toHaveCount(0);
    expect(calls.onboarding).toEqual([]);
  });

  test('Nicht mehr anzeigen wird auf dem Server gespeichert und gilt nach Neuladen', async ({ page }) => {
    const { calls } = await newUser(page);
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.locator('#onb-never0').click();
    await expect(page.locator('.onb')).toHaveCount(0);
    expect(calls.onboarding).toEqual([{ skipped: true }]);
    await page.reload();
    await expect(page.locator('h1.section-title').first()).toBeVisible();
    await expect(page.locator('.onb')).toHaveCount(0);
  });

  test('kompletter Durchlauf speichert Name, Freigaben und Jahresziel', async ({ page }) => {
    const { calls } = await newUser(page);
    await page.goto('/app#/');
    const wizard = page.locator('.onb');
    await expect(wizard).toBeVisible();

    await page.locator('#onb-name').fill('Ada');
    await page.locator('#onb-next').click();
    await expect(eyebrow(page)).toContainText('Schritt 2 von 6');
    await page.locator('#onb-next').click();
    await expect(eyebrow(page)).toContainText('Schritt 3 von 6');
    await page.locator('#onb-next').click();
    await expect(eyebrow(page)).toContainText('Schritt 4 von 6');
    await page.locator('#onb-next').click();
    await expect(eyebrow(page)).toContainText('Schritt 5 von 6');
    await page.locator('#onb-pub-reading').check();
    await page.locator('#onb-next').click();
    await expect(eyebrow(page)).toContainText('Schritt 6 von 6');
    await page.locator('#onb-goal').fill('12');
    await page.locator('#onb-next').click();

    await expect(wizard).toHaveCount(0);
    expect(calls.settings[0]).toEqual({ display_name: 'Ada' });
    expect(calls.settings[1]).toMatchObject({ public_reading: true });
    expect(calls.goal).toEqual([{ target_books: 12 }]);
    expect(calls.onboarding.at(-1)).toEqual({ onboarding_done: true });
  });

  test('Schritt überspringen wechselt ohne Speichern weiter, Zurück geht zurück', async ({ page }) => {
    const { calls } = await newUser(page);
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await expect(page.locator('#onb-back')).toBeHidden();
    await page.locator('#onb-next').click();
    await expect(eyebrow(page)).toContainText('Schritt 2 von 6');
    const saved = calls.settings.length;
    await page.locator('#onb-skip').click();
    await expect(eyebrow(page)).toContainText('Schritt 3 von 6');
    await page.locator('#onb-back').click();
    await expect(eyebrow(page)).toContainText('Schritt 2 von 6');
    expect(calls.settings.length).toBe(saved);
  });

  test('Verlassen mitten drin: auf der Übersicht ein ruhiger Hinweis statt des Assistenten', async ({ page }) => {
    await newUser(page);
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.locator('#onb-next').click();
    await page.locator('#onb-skip').click();
    await expect(eyebrow(page)).toContainText('Schritt 3 von 6');
    await page.reload();
    await page.goto('/app#/dashboard');
    await expect(page.locator('.onb')).toHaveCount(0);
    await expect(page.locator('#onb-resume')).toContainText('Einrichtung fortsetzen (Schritt 3 von 6)');
    await page.locator('[data-onb-resume]').click();
    await expect(page.locator('.onb')).toBeVisible();
    await expect(eyebrow(page)).toContainText('Schritt 3 von 6');
  });

  test('Hinweis auf der Übersicht: Nicht mehr anzeigen speichert und blendet ihn aus', async ({ page }) => {
    const { calls } = await newUser(page);
    await page.goto('/app#/');
    await page.locator('#onb-next').click();
    await page.locator('#onb-skip').click();
    await page.keyboard.press('Escape');
    await page.goto('/app#/dashboard');
    await expect(page.locator('#onb-resume')).toBeVisible();
    await page.locator('[data-onb-never]').click();
    await expect(page.locator('#onb-resume')).toHaveCount(0);
    expect(calls.onboarding.at(-1)).toEqual({ skipped: true });
  });

  test('Beenden bietet Später und Nicht mehr anzeigen an', async ({ page }) => {
    const { calls } = await newUser(page);
    await page.goto('/app#/');
    await page.locator('#onb-next').click();
    await page.locator('#onb-skip').click();
    await page.locator('#onb-exit-toggle').click();
    await expect(page.locator('#onb-exit')).toBeVisible();
    await page.locator('#onb-never').click();
    await expect(page.locator('.onb')).toHaveCount(0);
    expect(calls.onboarding).toEqual([{ skipped: true }]);
  });

  test('Speicherfehler bleibt sichtbar und im Schritt', async ({ page }) => {
    await newUser(page, { failSettings: true });
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.locator('#onb-name').fill('Ada');
    await page.locator('#onb-next').click();
    await expect(page.locator('#onb-error')).toBeVisible();
    await expect(eyebrow(page)).toContainText('Schritt 1 von 6');
  });

  test('Scheitert das Speichern offline, gilt die Entscheidung lokal und wird nachgereicht', async ({ page }) => {
    const { calls, ctl } = await newUser(page, { failOnboarding: true });
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.locator('#onb-never0').click();
    await expect(page.locator('.onb')).toHaveCount(0);
    expect(calls.onboarding).toEqual([{ skipped: true }]);
    // Nächster Start mit Verbindung: die gemerkte Entscheidung kommt auf den Server.
    ctl.failOnboarding = false;
    await page.reload();
    await expect(page.locator('h1.section-title').first()).toBeVisible();
    await expect(page.locator('.onb')).toHaveCount(0);
    expect(calls.onboarding.at(-1)).toEqual({ skipped: true });
  });

  test('fertiger Nutzer löst keine zusätzlichen Requests und kein Laden der Module aus', async ({ page }) => {
    const modules = [];
    page.on('request', (req) => {
      if (/\/js\/(onboarding|tour)\.js/.test(req.url())) modules.push(req.url());
    });
    const { calls } = await newUser(page, { done: true });
    await page.goto('/app#/');
    await expect(page.locator('h1.section-title').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(calls.onboarding).toEqual([]);
    expect(modules).toEqual([]);
    await expect(page.locator('.onb')).toHaveCount(0);
  });

  test('Freigaben zeigen den Ist-Zustand und Lesekreis fehlt ohne Feature', async ({ page }) => {
    await newUser(page);
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.locator('#onb-next').click();
    for (let i = 0; i < 3; i += 1) await page.locator('#onb-skip').click();
    await expect(eyebrow(page)).toContainText('Schritt 5 von 6');
    await expect(page.locator('#onb-pub-profile')).toBeChecked();
    await expect(page.locator('#onb-pub-reading')).not.toBeChecked();
    await expect(page.locator('#onb-circle-mode')).toHaveCount(0);
  });
});

test.describe('Einrichtung in den Einstellungen (Hilfe)', () => {
  test('erledigt zeigt das Datum; Schalter gilt nicht mehr für den Start', async ({ page }) => {
    await newUser(page, { done: true });
    await page.goto('/app#/settings/hilfe');
    await expect(page.locator('#onb-state-line')).toHaveText('Erledigt am 17/12/2026');
    await expect(page.locator('#onb-offer')).toBeChecked();
  });

  test('Schalter aus und an: Zustand und Anbieten werden gespeichert', async ({ page }) => {
    const { calls } = await newUser(page);
    await page.goto('/app#/settings/hilfe');
    // Offen: der Assistent meldet sich beim Start; „Später“ schließt ihn für heute.
    await expect(page.locator('.onb')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#onb-state-line')).toHaveText('Noch offen');
    await page.locator('#onb-offer').uncheck();
    await expect(page.locator('#onb-state-line')).toHaveText('Übersprungen');
    expect(calls.onboarding.at(-1)).toEqual({ skipped: true });
    await page.locator('#onb-offer').check();
    await expect(page.locator('#onb-state-line')).toHaveText('Noch offen');
    expect(calls.onboarding.at(-1)).toEqual({ skipped: false });
  });

  test('Einrichtung starten öffnet den Assistenten von vorn, auch nach Überspringen', async ({ page }) => {
    await newUser(page, { skipped: true });
    await page.goto('/app#/settings/hilfe');
    await expect(page.locator('#onb-state-line')).toHaveText('Übersprungen');
    await page.locator('#sec-einrichtung [data-onb-start]').click();
    await expect(page.locator('.onb')).toBeVisible();
    await expect(eyebrow(page)).toContainText('Schritt 1 von 6');
  });
});

test.describe('Funktions-Tour (T87)', () => {
  // Klickt „Weiter“ und wartet, bis sich der Schritt ändert oder die Tour endet.
async function clickNext(page) {
  const before = await page.locator('#tour-title').textContent().catch(() => null);
  await page.locator('#tour-next').click();
  await expect.poll(async () => (await page.locator('.tour').count()) === 0
    || (await page.locator('#tour-title').textContent()) !== before).toBe(true);
}

async function startTourFromSettings(page) {
    await page.goto('/app#/settings/hilfe');
    await page.locator('#sec-einrichtung [data-tour-start]').click();
    await expect(page.locator('#tour-count')).toContainText('Schritt 1 von');
    await expect(page.locator('#tour-title')).not.toHaveText('');
  }

  test('Tour läuft durch und endet auf der Ausgangsroute', async ({ page }) => {
    const { calls } = await newUser(page, { done: true });
    await startTourFromSettings(page);
    const bubble = page.locator('.tour-bubble');
    let guard = 0;
    while (await page.locator('.tour').count() && guard < 20) {
      guard += 1;
      const label = await bubble.locator('#tour-next').textContent();
      await clickNext(page);
      if (label.trim() === 'Fertig') break;
    }
    await expect(page.locator('.tour')).toHaveCount(0);
    await expect(page.locator('body')).not.toHaveClass(/is-guided/);
    expect(page.url()).toContain('#/settings/hilfe');
    expect(guard).toBeGreaterThan(3);
    expect(calls.onboarding.at(-1)).toEqual({ tour_done: true });
  });

  test('Esc beendet die Tour', async ({ page }) => {
    await newUser(page, { done: true });
    await startTourFromSettings(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('.tour')).toHaveCount(0);
  });

  test('Pfeiltasten und Tastenbefehle wirken nicht während der Tour', async ({ page }) => {
    await newUser(page, { done: true });
    await startTourFromSettings(page);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#tour-count')).toContainText('Schritt 2 von');
    await page.keyboard.press('g');
    await page.keyboard.press('s');
    expect(page.url()).not.toContain('#/stats');
    await page.keyboard.press('Escape');
  });

  test('fehlende Elemente werden übersprungen', async ({ page }) => {
    await newUser(page, { done: true });
    await startTourFromSettings(page);
    // Erst nach dem Start: der Helfer lädt die Seite neu.
    await page.addStyleTag({ content: '#btn-mobile-filters, #filter-owner { display: none !important; }' });
    const titles = [];
    let guard = 0;
    while (await page.locator('.tour').count() && guard < 20) {
      guard += 1;
      titles.push(await page.locator('#tour-title').textContent());
      const label = await page.locator('#tour-next').textContent();
      await clickNext(page);
      if (label.trim() === 'Fertig') break;
    }
    expect(titles).not.toContain('Filter');
    expect(titles).toContain('Tags');
    await page.keyboard.press('Escape');
  });

  test('Nicht-Admin sieht keine Admin-Schritte', async ({ page }) => {
    await newUser(page, { done: true, admin: false });
    await startTourFromSettings(page);
    const titles = [];
    let guard = 0;
    while (await page.locator('.tour').count() && guard < 20) {
      guard += 1;
      titles.push(await page.locator('#tour-title').textContent());
      const label = await page.locator('#tour-next').textContent();
      await clickNext(page);
      if (label.trim() === 'Fertig') break;
    }
    expect(titles).not.toContain('Anfragen und Ablage');
    expect(titles).toContain('Filter');
  });
});
