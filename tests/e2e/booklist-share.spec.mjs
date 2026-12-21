import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// T78: Teilen-Link, QR-Dialog und Widerruf auf der Buchdetailseite (T69), gegen die gemockte API.

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
  // Keine Systemfreigabe in Headless-Browsern: Aufrufe merken, damit der Test sie prüfen kann.
  await page.addInitScript(() => {
    window.__shared = [];
    navigator.share = async (data) => { window.__shared.push(data); };
  });
  await page.route('**/s/*/qr.svg', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' }));
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Teilen: Link wird angelegt und bei erneutem Teilen wiederverwendet', async ({ page }) => {
  await page.goto('/app#/book/b1?teil=verwaltung');
  await page.locator('#btn-share-book').click();
  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(1);
  const first = await page.evaluate(() => window.__shared[0].url);
  expect(first).toMatch(/\/s\/tok[^/]+$/);

  await page.locator('#btn-share-book').click();
  await expect.poll(() => page.evaluate(() => window.__shared.length)).toBe(2);
  expect(await page.evaluate(() => window.__shared[1].url)).toBe(first);
});

test('QR-Dialog zeigt Code und Link, Widerrufen macht ihn ungültig', async ({ page }) => {
  await page.goto('/app#/book/b1?teil=verwaltung');
  await page.locator('#btn-share-qr').click();
  const modal = page.locator('.share-qr-modal');
  await expect(modal).toBeVisible();
  const img = modal.locator('.share-qr-img');
  await expect(img).toHaveAttribute('src', /\/s\/tok[^/]+\/qr\.svg$/);
  await expect(img).toHaveAttribute('alt', /Privatbuch 1/);
  await expect(modal.locator('.share-qr-url')).toContainText('/s/tok');
  const firstSrc = await img.getAttribute('src');

  await modal.locator('#btn-share-revoke').click();
  await page.locator('.confirm-dialog .confirm-ok').click();
  await expect(page.getByText('Freigabe widerrufen.')).toBeVisible();
  await expect(modal).toBeHidden();

  // Nach dem Widerruf ist der alte Link tot: der nächste QR-Code bekommt einen neuen Token.
  await page.locator('#btn-share-qr').click();
  await expect(modal).toBeVisible();
  await expect.poll(() => modal.locator('.share-qr-img').getAttribute('src')).not.toBe(firstSrc);
});

test('Widerruf ohne Bestätigung bleibt ohne Wirkung', async ({ page }) => {
  await page.goto('/app#/book/b1?teil=verwaltung');
  await page.locator('#btn-share-qr').click();
  const modal = page.locator('.share-qr-modal');
  await expect(modal).toBeVisible();
  const src = await modal.locator('.share-qr-img').getAttribute('src');

  await modal.locator('#btn-share-revoke').click();
  await page.locator('.confirm-dialog .confirm-cancel').click();
  await expect(modal).toBeVisible();
  await expect(modal.locator('.share-qr-img')).toHaveAttribute('src', src);
});
