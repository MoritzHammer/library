import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const YEAR = new Date().getFullYear();

// Zustand für einen neuen Nutzer: /api/me meldet offene Einrichtung, bis der Abschluss gespeichert ist.
async function newUser(page, { done = false, admin = false, failSettings = false, failOnboarding = false } = {}) {
  const calls = { settings: [], onboarding: [], goal: [], circle: 0 };
  let state = { onboarding_done: done, tour_done: true };
  await page.route('**/api/me', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ...fx.me, ...state, is_admin: admin, open_public_requests: 0, features: {} }),
  }));
  await page.route('**/api/me/settings', (route) => {
    calls.settings.push(route.request().postDataJSON());
    if (failSettings) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Serverfehler' }) });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.route('**/api/me/onboarding', (route) => {
    calls.onboarding.push(route.request().postDataJSON());
    if (failOnboarding) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Serverfehler' }) });
    const body = route.request().postDataJSON();
    if (body.onboarding_done !== undefined) state = { ...state, onboarding_done: body.onboarding_done };
    if (body.tour_done !== undefined) state = { ...state, tour_done: body.tour_done };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ onboarding_done: state.onboarding_done, tour_done: state.tour_done }) });
  });
  await page.route(`**/api/goals/${YEAR}`, (route) => {
    calls.goal.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  return calls;
}

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Einrichtung beim ersten Login (T87)', () => {
  test('neuer Nutzer sieht den Wizard genau einmal', async ({ page }) => {
    const calls = await newUser(page);
    await page.goto('/app#/');
    const wizard = page.locator('.onb');
    await expect(wizard).toBeVisible();
    await expect(wizard.locator('.onb-eyebrow')).toContainText('Schritt 1 von 6');
    await page.locator('#onb-skip-all').click();
    await expect(wizard).toHaveCount(0);
    expect(calls.onboarding).toEqual([{ onboarding_done: true }]);
    await page.reload();
    await expect(page.locator('h1.section-title')).toBeVisible();
    await expect(page.locator('.onb')).toHaveCount(0);
  });

  test('kompletter Durchlauf speichert Name, Freigaben und Jahresziel', async ({ page }) => {
    const calls = await newUser(page);
    await page.goto('/app#/');
    const wizard = page.locator('.onb');
    await expect(wizard).toBeVisible();

    await page.locator('#onb-name').fill('Ada');
    await page.locator('#onb-next').click();
    await expect(wizard.locator('.onb-eyebrow')).toContainText('Schritt 2 von 6');
    await page.locator('#onb-next').click();
    await expect(wizard.locator('.onb-eyebrow')).toContainText('Schritt 3 von 6');
    await page.locator('#onb-next').click();
    await expect(wizard.locator('.onb-eyebrow')).toContainText('Schritt 4 von 6');
    await page.locator('#onb-next').click();
    await expect(wizard.locator('.onb-eyebrow')).toContainText('Schritt 5 von 6');
    await page.locator('#onb-pub-reading').check();
    await page.locator('#onb-next').click();
    await expect(wizard.locator('.onb-eyebrow')).toContainText('Schritt 6 von 6');
    await page.locator('#onb-goal').fill('12');
    await page.locator('#onb-next').click();

    await expect(wizard).toHaveCount(0);
    expect(calls.settings[0]).toEqual({ display_name: 'Ada' });
    expect(calls.settings[1]).toMatchObject({ public_reading: true });
    expect(calls.goal).toEqual([{ target_books: 12 }]);
    expect(calls.onboarding.at(-1)).toEqual({ onboarding_done: true });
  });

  test('Schritt überspringen wechselt ohne Speichern weiter, Zurück geht zurück', async ({ page }) => {
    const calls = await newUser(page);
    await page.goto('/app#/');
    const wizard = page.locator('.onb');
    await expect(wizard).toBeVisible();
    await expect(page.locator('#onb-back')).toBeHidden();
    await page.locator('#onb-skip').click();
    await expect(wizard.locator('.onb-eyebrow')).toContainText('Schritt 2 von 6');
    await page.locator('#onb-back').click();
    await expect(wizard.locator('.onb-eyebrow')).toContainText('Schritt 1 von 6');
    expect(calls.settings).toEqual([]);
  });

  test('Reload mitten im Wizard setzt den Schritt fort', async ({ page }) => {
    await newUser(page);
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.locator('#onb-skip').click();
    await page.locator('#onb-skip').click();
    await expect(page.locator('.onb-eyebrow')).toContainText('Schritt 3 von 6');
    await page.reload();
    await expect(page.locator('.onb')).toBeVisible();
    await expect(page.locator('.onb-eyebrow')).toContainText('Schritt 3 von 6');
  });

  test('Speicherfehler bleibt sichtbar und im Schritt', async ({ page }) => {
    await newUser(page, { failSettings: true });
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.locator('#onb-name').fill('Ada');
    await page.locator('#onb-next').click();
    await expect(page.locator('#onb-error')).toBeVisible();
    await expect(page.locator('.onb-eyebrow')).toContainText('Schritt 1 von 6');
  });

  test('fertiger Nutzer löst keine zusätzlichen Requests und kein Laden der Module aus', async ({ page }) => {
    const modules = [];
    page.on('request', (req) => {
      if (/\/js\/(onboarding|tour)\.js/.test(req.url())) modules.push(req.url());
    });
    const calls = await newUser(page, { done: true });
    await page.goto('/app#/');
    await expect(page.locator('h1.section-title')).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(calls.onboarding).toEqual([]);
    expect(modules).toEqual([]);
    await expect(page.locator('.onb')).toHaveCount(0);
  });

  test('Esc überspringt die Einrichtung', async ({ page }) => {
    const calls = await newUser(page);
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.onb')).toHaveCount(0);
    expect(calls.onboarding).toEqual([{ onboarding_done: true }]);
  });

  test('Fehler beim Abschluss öffnet den Wizard in derselben Sitzung nicht erneut', async ({ page }) => {
    await newUser(page, { failOnboarding: true });
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.onb')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('h1.section-title')).toBeVisible();
    await expect(page.locator('.onb')).toHaveCount(0);
  });

  test('Freigaben zeigen den Ist-Zustand und Lesekreis fehlt ohne Feature', async ({ page }) => {
    await newUser(page);
    await page.goto('/app#/');
    await expect(page.locator('.onb')).toBeVisible();
    for (let i = 0; i < 4; i += 1) await page.locator('#onb-skip').click();
    await expect(page.locator('.onb-eyebrow')).toContainText('Schritt 5 von 6');
    await expect(page.locator('#onb-pub-profile')).toBeChecked();
    await expect(page.locator('#onb-pub-reading')).not.toBeChecked();
    await expect(page.locator('#onb-circle-mode')).toHaveCount(0);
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
    await page.goto('/app#/settings/general');
    await page.locator('#sec-einrichtung [data-tour-start]').click();
    await expect(page.locator('#tour-count')).toContainText('Schritt 1 von');
    await expect(page.locator('#tour-title')).not.toHaveText('');
  }

  test('Tour läuft durch und endet auf der Ausgangsroute', async ({ page }) => {
    const calls = await newUser(page, { done: true });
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
    expect(page.url()).toContain('#/settings/general');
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
