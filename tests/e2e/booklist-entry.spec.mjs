import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

const ENTRY = {
  list: { id: 'test-list', title: 'Testliste', source_label: 'Test', source_url: 'https://example.invalid/', language: 'de', ranked: true, pending: false, count: 2, owned_count: 0 },
  index: 1,
  entry: { rank: 2, title: 'Probebuch', author: 'Kim Beispiel', year: 1950, isbn13: null, owned_book_id: null, on_wishlist: false, wishlist_book_id: null },
  cover_url: null,
  also_in: [{ list_id: 'andere', title: 'Andere Liste', ranked: false, rank: null }],
};

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: [] });
  await page.route('**/api/booklists/test-list/entries/1', (r) => r.fulfill({ json: ENTRY }));
  await page.route('**/api/search/metadata**', (r) => r.fulfill({ json: [{ title: 'Probebuch', authors: ['Kim Beispiel'], description: 'Eine kurze Beschreibung.', page_count: 222, genres: [], source: 'test' }] }));
  await page.route('**/api/books', async (r) => {
    if (r.request().method() === 'POST') return r.fulfill({ status: 201, json: { id: 'neu1', title: 'Probebuch', authors: ['Kim Beispiel'] } });
    return r.fallback();
  });
  await page.route('**/api/books/neu1', (r) => r.fulfill({ json: { id: 'neu1', title: 'Probebuch', authors: ['Kim Beispiel'], formats: [], shelf_ids: [] } }));
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Bestenlisten-Eintrag: Detailseite mit Beschreibung und Wunschliste', async ({ page }) => {
  await page.goto('/app#/booklist/test-list/1');
  await expect(page.locator('#bl-entry-title')).toHaveText('Probebuch');
  await expect(page.locator('#bl-entry-desc')).toContainText('Eine kurze Beschreibung.');
  await expect(page.locator('#bl-entry-facts')).toContainText('222');
  await expect(page.locator('.bl-entry-also')).toContainText('Andere Liste');
  await page.locator('[data-entry-action="wish"]').click();
  await expect(page.locator('#bl-entry-actions')).toContainText('Auf deiner Wunschliste');
});
