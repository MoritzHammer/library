import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const READING = [
  { ...fx.appBooks[0], id: 'r1', title: 'Ein sehr langer Buchtitel, der über mehrere Zeilen umbrechen muss', authors: ['Kim Beispiel'], status: 'reading', page_count: 300, current_page: 120, finished_at: null, has_cover: false },
  { ...fx.appBooks[1], id: 'r2', title: 'Ohne Seitenzahl', authors: ['Lee Test'], status: 'reading', page_count: null, current_page: null, finished_at: null, has_cover: false },
];

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: [] });
  await page.route('**/api/books', (r) => (r.request().method() === 'GET'
    ? r.fulfill({ json: [...READING, ...fx.appBooks.slice(2)] })
    : r.fallback()));
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

const cardIds = (page) => page.locator('[data-widget-id]').evaluateAll((els) => els.map((e) => e.dataset.widgetId));

test('Standardanordnung zeigt die bisherigen Teile der Übersicht', async ({ page }) => {
  await page.goto('/app#/dashboard');
  await expect(page.locator('[data-widget-id="reading"] .dash-reading-card').first()).toBeVisible();
  const ids = await cardIds(page);
  for (const id of ['today', 'streak', 'goal', 'next_count', 'reading', 'next_list', 'activity', 'connections']) {
    expect(ids, id).toContain(id);
  }
});

test('Anpassen: Galerie mit Vorschau, Hinzufügen speichert das Layout', async ({ page }) => {
  const puts = [];
  await page.route('**/api/me/widgets', (r) => {
    if (r.request().method() === 'PUT') puts.push(r.request().postDataJSON());
    return r.fallback();
  });
  await page.goto('/app#/dashboard');
  await page.locator('#dash-customize').click();
  await expect(page.locator('.dash-gallery')).toBeVisible();
  await expect(page.locator('.dash-gallery-item')).toHaveCount(await page.locator('.dash-gallery-item').count());
  expect(await page.locator('.dash-gallery-item').count()).toBeGreaterThanOrEqual(8);
  await page.locator('[data-add="heatmap"]').click();
  await expect(page.locator('[data-widget-id="heatmap"]')).toBeVisible();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  expect(puts.at(-1).layout.map((s) => s.id)).toContain('heatmap');
});

test('Entfernen, Größe und Zurücksetzen', async ({ page }) => {
  const puts = [];
  await page.route('**/api/me/widgets', (r) => {
    if (r.request().method() === 'PUT') puts.push(r.request().postDataJSON());
    return r.fallback();
  });
  await page.goto('/app#/dashboard');
  await page.locator('#dash-customize').click();
  await page.locator('[data-widget-id="streak"] [data-remove]').click();
  await expect(page.locator('[data-widget-id="streak"]')).toHaveCount(0);
  await page.locator('[data-widget-id="goal"] [data-size="l"]').click();
  await expect(page.locator('[data-widget-id="goal"]')).toHaveClass(/dash-w--l/);
  page.once('dialog', (d) => d.accept());
  await page.locator('#dash-reset').click();
  await expect.poll(() => puts.at(-1)?.layout).toBeNull();
});

test('Reihenfolge per Knopf und Alt + Pfeiltaste, gespeichert und nach Neuladen wieder da', async ({ page }) => {
  await page.goto('/app#/dashboard');
  await page.locator('#dash-customize').click();
  const before = await cardIds(page);
  expect(before.indexOf('goal')).toBeGreaterThan(before.indexOf('today'));
  await page.locator('[data-widget-id="goal"] [data-move="-1"]').click();
  await expect.poll(async () => (await cardIds(page)).indexOf('goal')).toBe(before.indexOf('goal') - 1);
  const mid = await cardIds(page);
  await page.locator('[data-widget-id="streak"] [data-move="1"]').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(async () => (await cardIds(page)).indexOf('streak')).toBe(mid.indexOf('streak') - 1);
  await page.locator('#dash-done').click();
  const after = await cardIds(page);
  await page.reload();
  await expect(page.locator('[data-widget-id="reading"]').first()).toBeVisible();
  expect(await cardIds(page)).toEqual(after);
});

test('Ein fehlschlagendes Widget reißt die anderen nicht mit', async ({ page }) => {
  await page.route('**/api/activity**', (r) => (r.request().method() === 'GET'
    ? r.fulfill({ status: 500, json: { message: 'kaputt' } })
    : r.fallback()));
  await page.goto('/app#/dashboard');
  await expect(page.locator('[data-widget-id="streak"] .dash-w-error')).toBeVisible();
  await expect(page.locator('[data-widget-id="reading"] .dash-reading-card').first()).toBeVisible();
  await expect(page.locator('[data-widget-id="streak"] [data-widget-retry]')).toBeVisible();
});

test('Größe der Buchcover skaliert Übersicht: klein < mittel < groß', async ({ page }) => {
  await page.goto('/app#/dashboard');
  await expect(page.locator('.dash-reading-thumb').first()).toBeVisible();
  const widths = {};
  for (const size of ['klein', 'mittel', 'gross']) {
    await page.evaluate((s) => document.documentElement.setAttribute('data-cover-size', s), size);
    widths[size] = await page.evaluate(() => document.querySelector('.dash-reading-thumb').getBoundingClientRect().width);
  }
  expect(widths.klein).toBeLessThan(widths.mittel);
  expect(widths.mittel).toBeLessThan(widths.gross);
});

test('Auf dem Handy kein horizontales Überlaufen', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'nur Handy');
  await page.goto('/app#/dashboard');
  await page.locator('#dash-customize').click();
  for (const size of ['klein', 'mittel', 'gross']) {
    await page.evaluate((s) => document.documentElement.setAttribute('data-cover-size', s), size);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, size).toBeLessThanOrEqual(0);
  }
});

test('Widgets einbinden: Schlüssel erzeugen zeigt ihn einmal und baut den Code', async ({ page }) => {
  await page.goto('/app#/settings/profile');
  await page.locator('#wk-create').click();
  await expect(page.locator('#wk-key')).toHaveValue(/^wgt_a{64}$/);
  await expect(page.locator('#wk-iframe')).toHaveValue(/\/widget\/lesen\?theme=tag&key=wgt_a{64}/);
  await expect(page.locator('#wk-homepage')).toContainText('Authorization: Bearer wgt_');
  await page.locator('#wk-art').selectOption('ziel');
  await expect(page.locator('#wk-iframe')).toHaveValue(/\/widget\/ziel\?/);
});
