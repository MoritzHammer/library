import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// T78: Bestenlisten gegen die gemockte API mit Zustand (Import und Wunschliste bleiben nach Neuladen).

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Liste wählen: Chips wechseln die Liste, ohne Rang und mit wartender Liste', async ({ page }) => {
  await page.goto('/app#/discover');
  await expect(page.locator('.booklist-row[data-row="0"]')).toContainText('Probebuch Eins');
  await page.locator('[data-list="unsort"]').click();
  await expect(page.locator('[data-list="unsort"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.booklist-panel')).toContainText('Ungeordnete Liste');
  await expect(page.locator('.booklist-row--unranked')).toHaveCount(2);
  await expect(page.locator('.booklist-rank')).toHaveCount(0);
  await page.locator('[data-list="folgt"]').click();
  await expect(page.locator('.booklist-pending')).toContainText('Liste folgt');
});

test('Import: Eintrag wird Buch, die Zeile zeigt „In Bibliothek“ auch nach dem Neuladen', async ({ page }) => {
  await page.goto('/app#/discover');
  const row = page.locator('.booklist-row[data-row="0"]');
  await row.locator('[data-action="import"]').click();
  await expect(row.locator('.booklist-actions')).toContainText('In Bibliothek');
  await page.reload();
  await expect(page.locator('.booklist-row[data-row="0"] .badge--read')).toContainText('In Bibliothek');
  await expect(page.locator('.booklist-row[data-row="1"] .badge--read')).toHaveCount(0);
});

test('Wunschliste: Einzelbuch setzen, dann „Fehlende auf Wunschliste“ nach Rückfrage', async ({ page }) => {
  await page.goto('/app#/discover');
  await page.locator('.booklist-row[data-row="1"] [data-action="wish"]').click();
  await expect(page.locator('.booklist-row[data-row="1"] .badge--wish')).toContainText('Auf Wunschliste');

  await page.locator('[data-action="wish-missing"]').click();
  await page.locator('.confirm-dialog .confirm-ok').click();
  await expect(page.locator('[data-action="wish-missing"]')).toBeDisabled();
  await expect(page.locator('.booklist-row[data-row="0"] .badge--wish')).toContainText('Auf Wunschliste');
  await expect(page.locator('.booklist-row[data-row="2"] .badge--wish')).toContainText('Auf Wunschliste');

  await page.reload();
  await expect(page.locator('.booklist-row .badge--wish')).toHaveCount(3);
});

test('Wunschbuch importieren: Importieren macht daraus ein Bibliotheksbuch', async ({ page }) => {
  await page.goto('/app#/discover');
  await page.locator('.booklist-row[data-row="2"] [data-action="wish"]').click();
  await expect(page.locator('.booklist-row[data-row="2"] .badge--wish')).toBeVisible();
  await page.locator('.booklist-row[data-row="2"] [data-action="import"]').click();
  await expect(page.locator('.booklist-row[data-row="2"] .badge--read')).toContainText('In Bibliothek');
  await page.reload();
  await expect(page.locator('.booklist-row[data-row="2"] .badge--wish')).toHaveCount(0);
  await expect(page.locator('.booklist-row[data-row="2"] .badge--read')).toContainText('In Bibliothek');
});
