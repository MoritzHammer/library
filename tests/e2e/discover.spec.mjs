import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// Entdecken: einklappbare Bereiche und Überraschungsbuch.

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Bereiche lassen sich einklappen und bleiben nach Neuladen zu', async ({ page }) => {
  await page.goto('/app#/discover');
  const shelf = page.locator('[data-disc-section="regal"]');
  const universe = page.locator('[data-disc-section="universum"]');
  await expect(shelf).toHaveAttribute('open', '');
  await expect(page.locator('#universe-canvas-host')).toBeVisible();

  await shelf.locator('summary').click();
  await universe.locator('summary').click();
  await expect(shelf).not.toHaveAttribute('open', '');
  await expect(page.locator('#universe-canvas-host')).toBeHidden();

  await page.reload();
  await expect(page.locator('[data-disc-section="ueberraschung"]')).toHaveAttribute('open', '');
  await expect(shelf).not.toHaveAttribute('open', '');
  await expect(page.locator('#universe-canvas-host')).toBeHidden();

  await universe.locator('summary').click();
  await expect(page.locator('#universe-canvas-host')).toBeVisible();
});

test('Überraschungsbuch: Quelle wählen, ziehen, auf die Wunschliste setzen', async ({ page }) => {
  await page.goto('/app#/discover');
  await page.locator('[data-surprise-source="fivebooks"]').click();
  await expect(page.locator('[data-surprise-source="fivebooks"]')).toHaveAttribute('aria-pressed', 'true');
  const [req] = await Promise.all([
    page.waitForRequest('**/api/discover/surprise?*'),
    page.locator('#btn-surprise-draw').click(),
  ]);
  expect(new URL(req.url()).searchParams.get('quelle')).toBe('fivebooks');
  const card = page.locator('.disc-surprise-card');
  await expect(card).toContainText('Walden');
  await expect(card).toContainText('Henry David Thoreau');
  await expect(card.getByRole('link', { name: 'Five Books' })).toHaveAttribute('href', /^https:\/\/fivebooks\.com\//);
  await expect(page.locator('#btn-surprise-draw')).toHaveText('Noch eins ziehen');

  const [wish] = await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/books')),
    card.locator('[data-surprise-wish]').click(),
  ]);
  expect(wish.postDataJSON()).toMatchObject({ title: 'Walden', ownership: 'none' });
});

test('Überraschungsbuch: Quelle nicht erreichbar zeigt den Grund', async ({ page }) => {
  await page.route('**/api/discover/surprise**', (r) => r.fulfill({ status: 502, json: { message: 'Five Books ist gerade nicht erreichbar.' } }));
  await page.goto('/app#/discover');
  await page.locator('#btn-surprise-draw').click();
  await expect(page.locator('#surprise-body')).toContainText('Five Books ist gerade nicht erreichbar.');
  await expect(page.locator('#btn-surprise-draw')).toBeEnabled();
});
