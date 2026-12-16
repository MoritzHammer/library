import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const LISTS = [
  { id: 'test-list', title: 'Testliste', source_label: 'Test', source_url: 'https://example.invalid/', language: 'de', ranked: true, pending: false, count: 3, owned_count: 1 },
  { id: 'unsort', title: 'Ungeordnete Liste', source_label: 'Test', source_url: 'https://example.invalid/', language: 'de', ranked: false, pending: false, count: 2, owned_count: 0 },
];

const entry = (rank, title, extra = {}) => ({
  rank, title, author: 'Kim Beispiel', year: 1950, isbn13: null,
  owned_book_id: null, on_wishlist: false, wishlist_book_id: null, ...extra,
});

const DETAILS = {
  'test-list': {
    id: 'test-list', title: 'Testliste', source_label: 'Test', source_url: 'https://example.invalid/',
    language: 'de', ranked: true, pending: false,
    entries: [
      entry(1, 'Probebuch Eins'),
      entry(2, 'Probebuch Zwei', { owned_book_id: 'own1' }),
      entry(3, 'Probebuch Drei'),
    ],
  },
  unsort: {
    id: 'unsort', title: 'Ungeordnete Liste', source_label: 'Test', source_url: 'https://example.invalid/',
    language: 'de', ranked: false, pending: false,
    entries: [entry(null, 'Ohne Rang Eins'), entry(null, 'Ohne Rang Zwei')],
  },
};

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: [] });
  await page.route('**/api/discover/**', (r) => r.fulfill({ json: { mood: 'all', favorite_authors: [], top_genres: [], from_library: [], co_readers: [] } }));
  await page.route('**/api/booklists', (r) => r.fulfill({ json: LISTS }));
  await page.route(/\/api\/booklists\/[^/]+$/, (r) => {
    const id = decodeURIComponent(new URL(r.request().url()).pathname.split('/').pop());
    return DETAILS[id] ? r.fulfill({ json: DETAILS[id] }) : r.fulfill({ status: 404, json: { message: 'nicht gefunden' } });
  });
  await page.route(/\/api\/booklists\/test-list\/entries\/\d+$/, (r) => {
    const index = Number(new URL(r.request().url()).pathname.split('/').pop());
    const e = DETAILS['test-list'].entries[index];
    return r.fulfill({ json: { list: { ...LISTS[0] }, index, entry: e, cover_url: null, also_in: [] } });
  });
  await page.route('**/api/search/metadata**', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/books', async (r) => {
    if (r.request().method() === 'POST') return r.fulfill({ status: 201, json: { id: 'neu1', title: 'Probebuch', authors: [] } });
    return r.fallback();
  });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Ganze Zeile ist klickbar: Klick in die Mitte führt zur Eintrags-Detailseite', async ({ page }) => {
  await page.goto('/app#/discover');
  const row = page.locator('.booklist-row[data-row="0"]');
  await expect(row).toBeVisible();
  // Auf dem Handy liegt die Mitte der hohen Zeile oft auf den Knöpfen, dort zielt der Test auf den Textbereich.
  const target = test.info().project.name.startsWith('mobile') ? row.locator('.booklist-info') : row;
  await target.click();
  await expect(page).toHaveURL(/#\/booklist\/test-list\/0$/);
  await expect(page.locator('#bl-entry-title')).toHaveText('Probebuch Eins');
});

test('Besitzt man das Buch, führt die Zeile direkt zur Buchseite', async ({ page }) => {
  await page.route('**/api/books/own1/booklists', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/books/own1', (r) => r.fulfill({ json: { ...fx.appBooks[0], id: 'own1', title: 'Probebuch Zwei', authors: ['Kim Beispiel'], status: 'read' } }));
  await page.goto('/app#/discover');
  const row = page.locator('.booklist-row[data-row="1"]');
  await row.scrollIntoViewIfNeeded();
  await row.locator('.booklist-info').click();
  await expect(page).toHaveURL(/#\/book\/own1$/);
});

test('Zeile ist per Tastatur erreichbar und zeigt Fokus', async ({ page }) => {
  await page.goto('/app#/discover');
  const link = page.locator('.booklist-row[data-row="2"] .booklist-link');
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/booklist\/test-list\/2$/);
  await page.goto('/app#/discover');
  await page.locator('.booklist-row[data-row="2"] .booklist-link').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  const bg = await page.locator('.booklist-row[data-row="2"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  const plain = await page.locator('.booklist-row[data-row="0"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).not.toBe(plain);
});

test('Knöpfe in der Zeile lösen keine Navigation aus', async ({ page }) => {
  await page.goto('/app#/discover');
  const before = page.url();
  await page.locator('.booklist-row[data-row="0"] [data-action="wish"]').click();
  await expect(page.locator('.booklist-row[data-row="0"] .badge--wish')).toBeVisible();
  expect(page.url()).toBe(before);
});

test('Unsortierte Liste: kein Rang-Platzhalter, Text beginnt links bündig', async ({ page }) => {
  await page.goto('/app#/discover');
  await page.locator('[data-list="unsort"]').click();
  const row = page.locator('.booklist-row--unranked').first();
  await expect(row).toBeVisible();
  await expect(page.locator('.booklist-rank')).toHaveCount(0);
  await expect(page.locator('.booklist-rank--none')).toHaveCount(0);
  const edges = await page.evaluate(() => {
    const list = document.querySelector('.booklist-rows').getBoundingClientRect().left;
    const title = document.querySelector('.booklist-row--unranked .booklist-title').getBoundingClientRect().left;
    return { list, title };
  });
  expect(Math.abs(edges.title - edges.list)).toBeLessThan(2);
});
