// Zurück-Navigation mit Gedächtnis (nav-memory.js) und Tastenbefehle (shortcuts.js).
import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const big = Array.from({ length: 150 }, (_, i) => ({ ...fx.appBooks[i % fx.appBooks.length], id: `L${i + 1}`, title: `Buch ${i + 1}` }));

async function mockBig(page) {
  await page.route(/\/api\/books(\?.*)?$/, (route) => (route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(big) })
    : route.fallback()));
  await page.route(/\/api\/books\/L\d+$/, (route) => {
    const id = route.request().url().split('/').pop();
    const b = big.find((x) => x.id === id);
    return route.fulfill({ status: b ? 200 : 404, contentType: 'application/json', body: JSON.stringify(b || { message: 'nicht gefunden' }) });
  });
}

const scrollY = (page) => page.evaluate(() => Math.round(window.scrollY));
const hashNow = (page) => page.evaluate(() => location.hash);

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Zurück merkt sich die Herkunft (Navigation)', () => {
  test('Bücher mit Ansicht und geladenen Karten, gescrollt ins Buch und zurück', async ({ page }) => {
    await mockBig(page);
    await page.goto('/app#/');
    await page.keyboard.press('r');
    await expect(page.locator('#overview-book-grid')).toBeVisible();
    await page.locator('#overview-grid-more').click();
    const cardsBefore = await page.locator('#overview-book-grid > *').count();
    expect(cardsBefore).toBeGreaterThan(120);

    await page.evaluate(() => window.scrollTo(0, 900));
    const link = page.locator('#overview-book-grid a[href="#/book/L130"]').first();
    await link.scrollIntoViewIfNeeded();
    const y = await scrollY(page);
    expect(y).toBeGreaterThan(400);
    await link.click();
    await expect(page).toHaveURL(/#\/book\/L130$/);
    await expect(page.locator('.detail-back')).toHaveText(/Zurück zu Bücher/);

    await page.locator('.detail-back').click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.locator('#overview-book-grid > *')).toHaveCount(cardsBefore);
    await expect.poll(() => scrollY(page)).toBeGreaterThanOrEqual(y - 3);
    expect(Math.abs((await scrollY(page)) - y)).toBeLessThanOrEqual(3);
    await expect(page.locator('#overview-book-grid')).toBeVisible();
  });

  test('Vom Dashboard aus: Zurück führt zur Übersicht', async ({ page }) => {
    await page.goto('/app#/dashboard');
    await expect(page.locator('[data-tab="dashboard"][aria-current="page"]').first()).toBeAttached();
    await page.evaluate(() => { location.hash = '#/book/b3'; });
    await expect(page).toHaveURL(/#\/book\/b3$/);
    const back = page.locator('.detail-back');
    await expect(back).toHaveText(/Zurück zur Übersicht/);
    await back.click();
    await expect(page).toHaveURL(/#\/dashboard$/);
  });

  test('Von Entdecken aus: Zurück führt nach Entdecken', async ({ page }) => {
    await page.goto('/app#/discover');
    await expect(page.locator('[data-tab="discover"][aria-current="page"]').first()).toBeAttached();
    await page.evaluate(() => { location.hash = '#/book/b4'; });
    const back = page.locator('.detail-back');
    await expect(back).toHaveText(/Zurück zu Entdecken/);
    await back.click();
    await expect(page).toHaveURL(/#\/discover$/);
  });

  test('Direktaufruf eines Buchs ohne Vorgänger: Zurück geht zu Bücher', async ({ page }) => {
    await page.goto('/app#/book/b2');
    const back = page.locator('.detail-back');
    await expect(back).toHaveText(/Zurück zu Bücher/);
    await expect(back).toHaveAttribute('href', '#/');
    await back.click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.locator('#view-root')).toBeVisible();
  });

  test('Buch zu Buch: Zurück geht Schritt für Schritt, keine Schleife', async ({ page }) => {
    await page.goto('/app#/');
    await page.locator('a[href="#/book/b1"]').first().click();
    await expect(page).toHaveURL(/#\/book\/b1$/);
    await expect(page.locator('.detail-back')).toBeVisible(); // erst gerendert, dann weiter
    await page.evaluate(() => { location.hash = '#/book/b2'; });
    await expect(page).toHaveURL(/#\/book\/b2$/);
    await expect(page.locator('.detail-back')).toHaveText(/Zurück zum Buch/);

    await page.locator('.detail-back').click();
    await expect(page).toHaveURL(/#\/book\/b1$/);
    await page.locator('.detail-back').click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.locator('#view-root')).toBeVisible();
    await page.waitForTimeout(200);
    await expect(page).toHaveURL(/#\/$/);
  });

  test('Browser-Zurück verhält sich wie der Knopf', async ({ page }) => {
    await page.goto('/app#/');
    await page.evaluate(() => { location.hash = '#/stats'; });
    await expect(page).toHaveURL(/#\/stats$/);
    await page.evaluate(() => { location.hash = '#/book/b5'; });
    await page.goBack();
    await expect(page).toHaveURL(/#\/stats$/);
  });

  test('Einstellungsseite: Zurück führt zur Liste der Einstellungen', async ({ page }, testInfo) => {
    test.skip(!testInfo.project.name.startsWith('mobile'), 'Am Desktop steht die Liste daneben');
    await page.goto('/app#/');
    await page.evaluate(() => { location.hash = '#/settings/hilfe'; });
    const back = page.locator('.settings-back');
    await expect(back).toHaveText(/Zurück zu Einstellungen/);
    await back.click();
    await expect(page).toHaveURL(/#\/settings$/);
  });
});

test.describe('Tastenbefehle', () => {
  test('g s öffnet die Statistik, g b die Bücher', async ({ page }) => {
    await page.goto('/app#/');
    await page.locator('#view-root').waitFor();
    await page.keyboard.press('g');
    await page.keyboard.press('s');
    await expect(page).toHaveURL(/#\/stats$/);
    await page.keyboard.press('g');
    await page.keyboard.press('b');
    await expect(page).toHaveURL(/#\/$/);
  });

  test('Taste im Eingabefeld löst nichts aus', async ({ page }) => {
    await page.goto('/app#/');
    await page.locator('#view-root').waitFor();
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.id = 'kb-test-input';
      document.body.append(input);
      input.focus();
    });
    const input = page.locator('#kb-test-input');
    await page.keyboard.type('gs');
    await expect(input).toHaveValue('gs');
    await expect(page).toHaveURL(/#\/$/);
    await page.locator('#kb-test-input').evaluate((el) => el.remove());
  });

  test('Strg-Kombinationen und offener Dialog lösen nichts aus', async ({ page }) => {
    await page.goto('/app#/');
    await page.keyboard.press('Control+g');
    await page.keyboard.press('s');
    await expect(page).toHaveURL(/#\/$/);
    await page.keyboard.press('?');
    await expect(page.locator('.shortcut-list')).toBeVisible();
    await page.keyboard.press('g');
    await page.keyboard.press('s');
    await expect(page).toHaveURL(/#\/$/);
  });

  test('? zeigt alle Tastenbefehle, die Einstellungen verlinken darauf', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith('mobile'), 'Touch-Geräte ohne Tastenbefehle');
    await page.goto('/app#/');
    await page.keyboard.press('?');
    await expect(page.locator('.shortcut-list')).toContainText('Statistik');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '#/settings/hilfe'; });
    await page.locator('#btn-show-shortcuts').click();
    await expect(page.locator('.shortcut-list')).toBeVisible();
  });

  test('Tooltip nennt den Befehl ohne Doppelung', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.startsWith('mobile'), 'Touch-Geräte ohne Hinweise');
    await page.goto('/app#/');
    const tab = page.locator('[data-tab="stats"]').first();
    await tab.hover();
    await expect(tab).toHaveAttribute('title', 'Lesestatistik (G, S)');
    await tab.hover();
    await expect(tab).toHaveAttribute('title', 'Lesestatistik (G, S)');
    await expect(tab).toHaveAttribute('aria-keyshortcuts', 'g s');
  });
});
