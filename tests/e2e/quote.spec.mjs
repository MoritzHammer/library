import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

const QUOTES = [
  { id: 'q1', quote_text: 'Erstes Lieblingszitat', is_favorite: true, book_id: 'b1', book_title: 'Buch Eins', book_authors: ['Autorin A'] },
  { id: 'q2', quote_text: 'Zweites Lieblingszitat', is_favorite: true, book_id: 'b2', book_title: 'Buch Zwei', book_authors: ['Autor B'] },
];

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: [] });
  await page.route('**/api/quotes', (route) => route.fulfill({ json: QUOTES }));
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Lieblingszitat steht in der Übersicht, nicht mehr bei den Büchern', async ({ page }) => {
  await page.goto('/app#/dashboard');
  const host = page.locator('#dash-quote-host');
  await expect(host.locator('.quote-spotlight-text')).toContainText('Erstes Lieblingszitat');
  await host.locator('#btn-next-quote').click();
  await expect(host.locator('.quote-spotlight-text')).toContainText('Zweites Lieblingszitat');
  await page.goto('/app#/');
  await expect(page.locator('h1.section-title')).toHaveText('BÜCHER');
  await expect(page.locator('.quote-spotlight')).toHaveCount(0);
});
