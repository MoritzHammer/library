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
  await page.locator('#dash-customize:visible, #dash-customize-foot:visible').first().click();
  await expect(page.locator('.dash-gallery')).toBeVisible();
  // Standardanordnung nutzt 17 von 20 Widgets; die Galerie zeigt die übrigen (plus Regal/Tag mit Auswahl).
  expect(await page.locator('.dash-gallery-item').count()).toBeGreaterThanOrEqual(5);
  await page.locator('[data-add="per_month"]').click();
  await expect(page.locator('[data-widget-id="per_month"]')).toBeVisible();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  expect(puts.at(-1).layout.map((s) => s.id)).toContain('per_month');
});

test('Entfernen, Größe und Zurücksetzen', async ({ page }) => {
  const puts = [];
  await page.route('**/api/me/widgets', (r) => {
    if (r.request().method() === 'PUT') puts.push(r.request().postDataJSON());
    return r.fallback();
  });
  await page.goto('/app#/dashboard');
  await page.locator('#dash-customize:visible, #dash-customize-foot:visible').first().click();
  await page.locator('[data-widget-id="streak"] [data-remove]').click();
  await expect(page.locator('[data-widget-id="streak"]')).toHaveCount(0);
  await page.locator('[data-widget-id="goal"] [data-size="m"]').click();
  await expect(page.locator('[data-widget-id="goal"]')).toHaveClass(/dash-w--m/);
  await page.locator('#dash-reset').click();
  await page.locator('.confirm-dialog .confirm-ok').click();
  await expect.poll(() => puts.at(-1)?.layout).toBeNull();
});

test('Reihenfolge per Knopf und Alt + Pfeiltaste, gespeichert und nach Neuladen wieder da', async ({ page }) => {
  await page.goto('/app#/dashboard');
  await page.locator('#dash-customize:visible, #dash-customize-foot:visible').first().click();
  const before = await cardIds(page);
  expect(before.indexOf('goal')).toBeGreaterThan(before.indexOf('today'));
  await page.locator('[data-widget-id="goal"] [data-move="-1"]').click();
  await expect.poll(async () => (await cardIds(page)).indexOf('goal')).toBe(before.indexOf('goal') - 1);
  const mid = await cardIds(page);
  await page.locator('[data-widget-id="streak"] [data-move="1"]').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(async () => (await cardIds(page)).indexOf('streak')).toBe(mid.indexOf('streak') - 1);
  await page.locator('#dash-customize:visible, #dash-customize-foot:visible').first().click();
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
  await page.locator('#dash-customize:visible, #dash-customize-foot:visible').first().click();
  for (const size of ['klein', 'mittel', 'gross']) {
    await page.evaluate((s) => document.documentElement.setAttribute('data-cover-size', s), size);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, size).toBeLessThanOrEqual(0);
  }
});

test('Widgets einbinden: Schlüssel erzeugen zeigt ihn einmal und baut den Code', async ({ page }) => {
  await page.goto('/app#/settings/geraete');
  await page.locator('#wk-create').click();
  await expect(page.locator('#wk-key')).toHaveValue(/^wgt_a{64}$/);
  await expect(page.locator('#wk-iframe')).toHaveValue(/\/widget\/lesen\?theme=tag&key=wgt_a{64}/);
  await expect(page.locator('#wk-homepage')).toContainText('Authorization: Bearer wgt_');
  await page.locator('#wk-art').selectOption('ziel');
  await expect(page.locator('#wk-iframe')).toHaveValue(/\/widget\/ziel\?/);
});

test('Schnellzugriff (Scriptable): Schlüssel erzeugen und Skript mit Schlüssel kopieren', async ({ page, context }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Zwischenablage nur auf dem Desktop-Projekt');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/app#/settings/geraete');
  const sec = page.locator('#sec-quick');
  await expect(sec).toContainText('Noch kein Schnellzugriff-Schlüssel');
  await sec.locator('#qk-create').click();
  await expect(sec.locator('#qk-key')).toHaveValue(/^qck_b{64}$/);
  await sec.locator('#qk-copy-script').click();
  await expect(sec.locator('#qk-copy-script')).toHaveText('Kopiert');
  const script = await page.evaluate(() => navigator.clipboard.readText());
  expect(script).toContain(`const START_KEY = 'qck_${'b'.repeat(64)}';`);
  expect(script).toContain(`const SERVER = '${new URL(page.url()).origin}';`);
  expect(script).toContain("'/api/quick/seiten'");
  expect(script).not.toContain('__SCHLUESSEL__');
});

// Lückenmessung: Die Summe der Kachelflächen (je um den halben Zwischenraum aufgeblasen,
// am Raster begrenzt) muss mindestens 92 % der Rasterfläche in der Standardanordnung füllen.
for (const width of [1280, 1920]) {
  test(`Standardanordnung füllt das Raster lückenlos (${width} px, mindestens 92 %)`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'Lückenmessung nur auf dem Desktop-Projekt');
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/app#/dashboard');
    await expect(page.locator('[data-widget-id="reading"] .dash-reading-card').first()).toBeVisible();
    const ratio = await page.evaluate(() => {
      const grid = document.querySelector('#dash-grid');
      const g = grid.getBoundingClientRect();
      const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
      const half = gap / 2;
      let covered = 0;
      for (const el of grid.querySelectorAll('.dash-w')) {
        const r = el.getBoundingClientRect();
        const l = Math.max(g.left, r.left - half), t = Math.max(g.top, r.top - half);
        const rr = Math.min(g.right, r.right + half), b = Math.min(g.bottom, r.bottom + half);
        if (rr > l && b > t) covered += (rr - l) * (b - t);
      }
      return covered / (g.width * g.height);
    });
    expect(ratio, `Abdeckung ${Math.round(ratio * 1000) / 10} %`).toBeGreaterThanOrEqual(0.92);
  });
}

test('Lange Titel und Zitate: nichts abgeschnitten, Zitat gekürzt und aufklappbar', async ({ page }) => {
  const title = 'Ein sehr langer Buchtitel mit Donaudampfschifffahrtsgesellschaft, der über mehrere Zeilen umbricht';
  const ids = ['next_list', 'activity', 'shelf', 'quote', 'covers', 'streak'];
  await page.route('**/api/me/widgets', (r) => r.fulfill({ json: { layout: ids.map((id) => ({ id, size: id === 'streak' ? 's' : 'm', ...(id === 'shelf' ? { opt: 's1' } : {}) })), known: [] } }));
  await page.route('**/api/shelves', (r) => r.fulfill({ json: [{ id: 's1', name: 'Regal', book_count: 8 }] }));
  await page.route('**/api/books', (r) => r.fulfill({ json: Array.from({ length: 8 }, (_, i) => ({ ...fx.appBooks[0], id: `l${i}`, title: `${title} ${i}`, status: i < 4 ? 'read' : 'want_to_read', ownership: 'owned', wishlist_rank: i, has_cover: false, shelf_ids: ['s1'] })) }));
  await page.route('**/api/quotes', (r) => r.fulfill({ json: [{ id: 'q1', quote_text: 'Ein langer Satz aus einem Buch. '.repeat(60), is_favorite: true, book_id: 'l1', book_title: title, book_authors: ['Kim Beispiel'], categories: [] }] }));
  await page.goto('/app#/dashboard');
  const quote = page.locator('[data-widget-id="quote"]');
  const more = quote.locator('#btn-quote-more');
  await expect(more).toBeVisible();
  const height = () => quote.evaluate((el) => el.getBoundingClientRect().height);
  expect(await height()).toBeLessThan(480);
  const cut = await page.evaluate(() => [...document.querySelectorAll('.dash-w-body, .dash-mini-list')]
    .filter((el) => !el.closest('[data-widget-id="covers"]') && el.scrollHeight > el.clientHeight + 1)
    .map((el) => el.closest('[data-widget-id]').dataset.widgetId));
  expect(cut).toEqual([]);
  await more.click();
  await expect(more).toHaveText('Weniger');
  expect(await height()).toBeGreaterThan(480);
});
