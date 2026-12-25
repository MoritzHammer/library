import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { appBooks } from './fixtures.mjs';

// Dialoge der Bücherseite: Sie liefen auf Fehler, weil Funktionen aus app.js nicht übergeben wurden.

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Schnellbewertung öffnet auch bei einem schon bewerteten Buch und speichert', async ({ page }) => {
  const book = { ...appBooks[0], rating: 8 };
  await page.route(/\/api\/books(\?.*)?$/, (route) => route.fulfill({ json: [book] }));
  await page.route(`**/api/books/${book.id}/reading`, async (route) => {
    const sent = JSON.parse(route.request().postData() || '{}');
    await route.fulfill({ json: { ...book, ...sent, book_id: book.id } });
  });
  await page.goto('/app#/');
  await page.locator(`.book-card[data-card-id="${book.id}"] a`).first().dispatchEvent('contextmenu');
  await page.locator('#lp-quick-rate').click();
  await expect(page.locator('#qr-readout')).toContainText('★');
  await page.locator('#qr-status [data-st="reading"]').click();
  await expect(page.locator('#qr-save-status')).toHaveText('Gespeichert ✓');
});

test('Vorschlag annehmen aktualisiert den Bestand ohne Fehler', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.startsWith('mobile'), 'Einstieg über die Seitenleiste');
  let open = true;
  await page.route('**/api/suggestions**', async (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: open ? [{ id: 's1', title: 'Vorgeschlagen', author: 'Kim Beispiel', suggester_name: 'Anna', status: 'pending', created_at: '2026-01-05T10:00:00Z' }] : [] });
    }
    open = false;
    return route.fulfill({ json: { book_id: 'neu1' } });
  });
  await page.route('**/api/books/neu1', (route) => route.fulfill({ json: { ...appBooks[0], id: 'neu1', title: 'Vorgeschlagen' } }));
  await page.goto('/app#/');
  await page.locator('#btn-open-suggestions').evaluate((el) => el.click());
  await expect(page.locator('#modal-body')).toContainText('Von Anna, 05/01/2026');
  await page.locator('[data-sug-phys="s1"]').click();
  await expect(page.locator('#modal-body')).toContainText('Noch keine Buchvorschläge eingegangen');
  await expect(page.locator('.book-card[data-card-id="neu1"]').first()).toBeAttached();
});
