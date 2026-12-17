import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

const DUE = [
  { id: 'qa', quote_text: 'Erstes Zitat zum Wiederholen', note: null, book_id: 'b1', book_title: 'Buch Eins', book_authors: ['Autorin A'], page_ref: 'S. 12', stage: 2, is_new: false, due_on: '2026-12-16' },
  { id: 'qb', quote_text: 'Zweites Zitat für heute', note: 'Mit Notiz', book_id: 'b2', book_title: 'Buch Zwei', book_authors: [], page_ref: null, stage: 0, is_new: true, due_on: null },
];

let posts;

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  posts = [];
  await mockApi(page, { unknown: [] });
  await page.route('**/api/me/widgets', (r) => (r.request().method() === 'GET'
    ? r.fulfill({ json: { layout: [{ id: 'quote_review', size: 'm' }], known: [] } })
    : r.fallback()));
  await page.route('**/api/quotes/review', (r) => r.fulfill({ json: { items: DUE, done_today: 0, due_total: 2, daily_limit: 5 } }));
  await page.route(/\/api\/quotes\/[^/]+\/review$/, (r) => {
    posts.push({ url: r.request().url(), body: r.request().postDataJSON() });
    return r.fulfill({ json: { stage: 1, due_on: '2026-12-20' } });
  });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Widget zeigt ein Zitat nach dem anderen und endet mit „Für heute fertig“', async ({ page }) => {
  await page.goto('/app#/dashboard');
  const card = page.locator('[data-widget-id="quote_review"]');
  await expect(card.locator('.qr-text')).toContainText('Erstes Zitat zum Wiederholen');
  await expect(card.locator('.qr-source')).toContainText('Buch Eins');
  await card.locator('[data-review="again"]').click();
  await expect(card.locator('.qr-text')).toContainText('Zweites Zitat für heute');
  await card.locator('[data-review="known"]').click();
  await expect(card.locator('.qr-done-title')).toHaveText('Für heute fertig');
  await expect(card.locator('.qr-done')).toContainText('2 von 5 heute erledigt');
  expect(posts.map((p) => [p.url.split('/').slice(-2)[0], p.body.result])).toEqual([['qa', 'again'], ['qb', 'known']]);
});

test('Leerer Zustand ohne fällige Zitate', async ({ page }) => {
  await page.unroute('**/api/quotes/review');
  await page.route('**/api/quotes/review', (r) => r.fulfill({ json: { items: [], done_today: 0, due_total: 0, daily_limit: 5 } }));
  await page.goto('/app#/dashboard');
  await expect(page.locator('[data-widget-id="quote_review"]')).toContainText('Gerade ist nichts zu wiederholen');
});

test('Fehler beim Laden bleibt auf dem Widget', async ({ page }) => {
  await page.unroute('**/api/quotes/review');
  await page.route('**/api/quotes/review', (r) => r.fulfill({ status: 500, json: { message: 'Serverfehler' } }));
  await page.goto('/app#/dashboard');
  await expect(page.locator('[data-widget-id="quote_review"] [role="alert"]')).toContainText('konnten nicht geladen werden');
  await expect(page.locator('[data-widget-id="quote_review"]')).toBeVisible();
});

test('Dialog auf der Zitate-Seite: öffnen, beantworten, Esc schließt und gibt den Fokus zurück', async ({ page }) => {
  await page.goto('/app#/quotes');
  const open = page.locator('#btn-quote-review');
  await open.click();
  const modal = page.locator('#modal-body');
  await expect(modal.locator('.qr-text')).toContainText('Erstes Zitat zum Wiederholen');
  await modal.locator('[data-review="known"]').click();
  await expect(modal.locator('.qr-text')).toContainText('Zweites Zitat für heute');
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal-backdrop')).toBeHidden();
  await expect(open).toBeFocused();
});

test('Knöpfe sind auf dem Handy mindestens 44 px hoch', async ({ page }, testInfo) => {
  await page.goto('/app#/dashboard');
  const button = page.locator('[data-widget-id="quote_review"] [data-review="known"]');
  await expect(button).toBeVisible();
  const box = await button.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  if (testInfo.project.name === 'mobile-390') {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
});
