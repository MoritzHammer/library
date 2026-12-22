import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

// Bibliothek mit veränderbarem Bestand; `calls` sammelt die Merge-Anfragen.
async function setup(page, { fail = false } = {}) {
  const store = { calls: [], books: fx.appBooks.map((b) => ({ ...b })) };
  await mockApi(page);
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/books', (route) => json(route, store.books));
  await page.route('**/api/duplicates/merge', (route) => {
    const body = route.request().postDataJSON();
    store.calls.push(body);
    if (fail) return json(route, { error: 'Zusammenführen fehlgeschlagen', message: 'Zusammenführen fehlgeschlagen' }, 500);
    store.books = store.books.filter((b) => b.id !== body.drop_id);
    return json(route, store.books.find((b) => b.id === body.keep_id));
  });
  await page.goto('/app#/settings/bibliothek?sec=sec-zusammenfuehren');
  return store;
}

const pick = async (page, key, title) => {
  await page.locator(`#merge-search-${key}`).fill(title);
  await page.locator(`[data-merge-slot="${key}"] .merge-pick`, { hasText: title }).first().click();
};

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
});
test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Zwei Bücher suchen, tauschen und zusammenführen', async ({ page }) => {
  const store = await setup(page);
  const sec = page.locator('#sec-zusammenfuehren');
  const run = sec.locator('[data-merge-run]');
  await expect(run).toBeDisabled();

  await pick(page, 'keep', 'Privatbuch 3');
  await expect(run).toBeDisabled();
  // Das gewählte Buch steht im zweiten Feld nicht mehr zur Wahl.
  await page.locator('#merge-search-drop').fill('privatbuch 3');
  await expect(sec.locator('.merge-pick')).toHaveCount(0);
  await expect(sec).toContainText('Keine passenden Bücher.');
  await pick(page, 'drop', 'Privatbuch 7');
  await expect(run).toBeEnabled();

  await sec.locator('[data-merge-swap]').click();
  await expect(sec.locator('[data-merge-slot="keep"]')).toContainText('Privatbuch 7');
  await expect(sec.locator('[data-merge-slot="drop"]')).toContainText('Privatbuch 3');

  // Abbrechen ändert nichts.
  await run.click();
  const dialog = page.getByRole('alertdialog').filter({ hasText: 'wird danach gelöscht' });
  await expect(dialog).toContainText('„Privatbuch 3“ geht in „Privatbuch 7“ auf');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  expect(store.calls).toEqual([]);

  await run.click();
  await dialog.getByRole('button', { name: 'Zusammenführen' }).click();
  await expect(page.locator('body')).toContainText('Bücher zusammengeführt.');
  expect(store.calls).toEqual([{ keep_id: 'b7', drop_id: 'b3' }]);

  // Felder sind leer, das entfernte Buch ist nicht mehr auffindbar.
  await page.locator('#merge-search-keep').fill('Privatbuch 3');
  await expect(sec.locator('[data-merge-slot="keep"]')).toContainText('Keine passenden Bücher.');
});

test('Fehler lässt die Auswahl stehen', async ({ page }) => {
  await setup(page, { fail: true });
  await pick(page, 'keep', 'Privatbuch 1');
  await pick(page, 'drop', 'Privatbuch 2');
  await page.locator('[data-merge-run]').click();
  await page.getByRole('alertdialog').filter({ hasText: 'wird danach gelöscht' }).getByRole('button', { name: 'Zusammenführen' }).click();
  await expect(page.locator('body')).toContainText('Zusammenführen fehlgeschlagen');
  await expect(page.locator('.merge-chosen')).toHaveCount(2);
  await expect(page.locator('[data-merge-run]')).toBeEnabled();
});

test('Kein seitliches Überlaufen, Treffer mindestens 44 px hoch', async ({ page }) => {
  await setup(page);
  await page.locator('#merge-search-keep').fill('autor');
  await expect(page.locator('.merge-pick')).toHaveCount(8);
  await expect(page.locator('#sec-zusammenfuehren')).toContainText('8 von 12 Treffern');
  const heights = await page.locator('.merge-pick').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
