import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const READING = [
  { ...fx.appBooks[0], id: 'r1', title: 'Ein sehr langer Buchtitel, der über mehrere Zeilen umbrechen muss und trotzdem sauber in der Karte bleibt', authors: ['Kim Beispiel'], status: 'reading', page_count: 300, current_page: 120, finished_at: null, has_cover: false },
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

test('Aktuell am Lesen: Cover links, Stand daneben, eine Eingabezeile', async ({ page }) => {
  await page.goto('/app#/dashboard');
  const card = page.locator('.dash-reading-card').first();
  await expect(card).toBeVisible();
  const geo = await card.evaluate((c) => {
    const box = (sel) => c.querySelector(sel).getBoundingClientRect();
    const tops = [...c.querySelectorAll('.dash-now-step > *')].map((el) => Math.round(el.getBoundingClientRect().top));
    const heights = [...c.querySelectorAll('.dash-now-step > *')].map((el) => el.getBoundingClientRect().height);
    return { thumb: box('.dash-reading-thumb'), info: box('.dash-reading-info'), bar: box('.bar-track'), step: box('.dash-now-step'), tops, heights };
  });
  expect(geo.thumb.right).toBeLessThanOrEqual(geo.info.left);
  expect(geo.bar.bottom).toBeLessThanOrEqual(geo.thumb.bottom + 1);
  expect(geo.step.top).toBeGreaterThanOrEqual(geo.bar.bottom);
  expect(new Set(geo.tops).size).toBe(1);
  expect(Math.min(...geo.heights)).toBeGreaterThanOrEqual(44);
  await expect(card.locator('.dash-reading-progress')).toContainText(/Seite \d+ von \d+/);
  await expect(card.locator('[role="progressbar"]')).toHaveAttribute('aria-valuenow', '40');
});

test('Aktuell am Lesen: Seiten loggen funktioniert weiterhin', async ({ page }) => {
  const body = new Promise((resolve) => {
    page.route('**/api/activity', async (r) => {
      if (r.request().method() !== 'POST') return r.fallback();
      resolve(r.request().postDataJSON());
      return r.fulfill({ status: 201, json: {} });
    });
  });
  await page.goto('/app#/dashboard');
  await page.locator('.dash-reading-card').first().locator('[data-bump-pages="15"]').click();
  const sent = await body;
  expect(sent).toMatchObject({ book_id: 'r1', pages_read: 15 });
});

test('Aktuell am Lesen: Karte ohne Seitenzahl zeigt Hinweis', async ({ page }) => {
  await page.goto('/app#/dashboard');
  await expect(page.locator('.dash-reading-card').nth(1)).toContainText('Seiten optional nachtragen');
});

test('Aktuell am Lesen: langer Titel bleibt in der Karte', async ({ page }) => {
  await page.goto('/app#/dashboard');
  await expect(page.locator('.dash-reading-title').first()).toBeVisible();
  const fits = await page.evaluate(() => {
    const c = document.querySelector('.dash-reading-card').getBoundingClientRect();
    const t = document.querySelector('.dash-reading-title').getBoundingClientRect();
    return t.right <= c.right && t.left >= c.left;
  });
  expect(fits).toBe(true);
});
