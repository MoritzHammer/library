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

test('Bereiche lassen sich einklappen und bleiben nach Neuladen zu', async ({ page, isMobile }) => {
  await page.goto('/app#/discover');
  const shelf = page.locator('[data-disc-section="regal"]');
  const universe = page.locator('[data-disc-section="universum"]');
  await expect(shelf).toHaveAttribute('open', '');
  // Am Handy sind die hinteren Bereiche am Anfang zu, damit die Seite kurz bleibt.
  await expect(page.locator('#universe-canvas-host')).toBeVisible({ visible: !isMobile });
  if (isMobile) await universe.locator('summary').click();
  await expect(page.locator('#universe-canvas-host')).toBeVisible();

  await shelf.locator('summary').click();
  await universe.locator('summary').click();
  await expect(shelf).not.toHaveAttribute('open', '');
  await expect(page.locator('#universe-canvas-host')).toBeHidden();

  // Das toggle-Ereignis kommt erst nach dem Klick: vor dem Neuladen auf das Speichern warten.
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('bib_discover_closed') || '[]').sort()))
    .toEqual(isMobile ? ['links', 'openlibrary', 'regal', 'universum'] : ['regal', 'universum']);
  await page.reload();
  await expect(page.locator('[data-disc-section="ueberraschung"]')).toHaveAttribute('open', '');
  await expect(shelf).not.toHaveAttribute('open', '');
  await expect(page.locator('#universe-canvas-host')).toBeHidden();

  await universe.locator('summary').click();
  await expect(page.locator('#universe-canvas-host')).toBeVisible();
});

test('Überraschungsbuch: Quelle wählen, ziehen, auf die Wunschliste setzen', async ({ page }) => {
  await page.goto('/app#/discover');
  await page.locator('#surprise-source').selectOption('fivebooks');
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

test('Linksammlung: Quellen der Bestenlisten offen, weitere Gruppen aufklappbar, Links extern', async ({ page, isMobile }) => {
  await page.goto('/app#/discover');
  if (isMobile) await page.locator('[data-disc-section="links"] > summary').click();
  const own = page.locator('[data-link-group="bestenlisten"]');
  await expect(own).toHaveAttribute('open', '');
  await expect(own.locator('a').first()).toBeVisible();
  const group = page.locator('[data-link-group="kuratiert"]');
  await expect(group.locator('a').first()).toBeHidden();
  await group.locator('summary').click();
  const link = group.getByRole('link', { name: /Five Books/ });
  await expect(link).toHaveAttribute('href', 'https://fivebooks.com/');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  const urls = await page.locator('[data-link-group]:not([data-link-group="bestenlisten"]) a').evaluateAll((as) => as.map((a) => a.href));
  expect(new Set(urls).size).toBe(urls.length);
});
