import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Seitenleiste (T75)', () => {
  test('Desktop: ein- und ausblenden, Zustand bleibt nach Reload', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    const sidebar = page.locator('#app-sidebar');
    const toggle = page.locator('#btn-sidebar-toggle');
    await expect(sidebar).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(sidebar).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.reload();
    await expect(sidebar).toBeHidden();
    await page.locator('#btn-sidebar-toggle').click();
    await expect(sidebar).toBeVisible();
  });

  test('Kopfzeile: Lupe fokussiert die Suche, Profil zeigt Initiale', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Header');
    await page.goto('/app#/');
    const name = (await page.locator('.user-menu-slot--desk [data-um-name]').textContent()).trim();
    await expect(page.locator('.user-menu-slot--desk .user-avatar')).toHaveText(name[0].toUpperCase());
    await page.locator('#btn-sidebar-toggle').click();
    await expect(page.locator('#app-sidebar')).toBeHidden();
    await page.locator('#btn-header-search').click();
    await expect(page.locator('#app-sidebar')).toBeVisible();
    await expect(page.locator('#gs-input')).toBeFocused();
  });

  test('Suche: / fokussiert, Bücher per Tastatur öffnen', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    await page.locator('#view-root').click();
    await page.keyboard.press('/');
    const input = page.locator('#gs-input');
    await expect(input).toBeFocused();
    await input.fill('Privatbuch 1');
    const options = page.locator('#gs-list [role="option"]');
    await expect(options.first()).toBeVisible();
    await expect(input).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/book\//);
  });

  test('Suche findet Einstellungsabschnitte und springt hin', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    await page.locator('#gs-input').fill('hintergrund');
    await page.locator('#gs-list [role="option"]', { hasText: 'Hintergrund' }).first().click();
    await expect(page).toHaveURL(/#\/settings\/darstellung\?sec=sec-hintergrund$/);
    await expect(page.locator('#sec-hintergrund')).toBeVisible();
  });

  test('Suche ohne Treffer zeigt Hinweis, Esc leert das Feld', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    const input = page.locator('#gs-input');
    await input.fill('gibt es garantiert nicht');
    await expect(page.locator('#gs-list')).toContainText('Keine Treffer');
    await page.keyboard.press('Escape');
    await expect(page.locator('#gs-list')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(input).toHaveValue('');
  });

  test('Ansicht: Umschalter folgt dem Zustand der Bücher-Übersicht', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    const shelves = page.locator('[data-sb-view="shelves"]');
    const grid = page.locator('[data-sb-view="grid"]');
    await expect(shelves).toHaveAttribute('aria-pressed', 'true');
    await grid.click();
    await expect(grid).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.view-toggle [data-view="grid"]')).toHaveAttribute('aria-pressed', 'true');
  });

  test('Anfragen-Schaltfläche fehlt für Nicht-Admins', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    await expect(page.locator('#app-sidebar')).toBeVisible();
    await expect(page.locator('#btn-open-public-requests')).toHaveCount(0);
    await expect(page.locator('#btn-open-tools')).toHaveAttribute('href', '#/settings');
  });

  test('Mobil: keine Seitenleiste, Aktionen liegen unter Mehr', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Mobil');
    await page.goto('/app#/');
    await expect(page.locator('#app-sidebar')).toBeHidden();
    await expect(page.locator('#menu-btn')).toBeHidden();
    await page.locator('#mobile-bottom-nav a[data-tab="mehr"]').click();
    await expect(page).toHaveURL(/#\/mehr$/);
    await expect(page.locator('.more-account')).toBeVisible();
    await expect(page.locator('[data-more-action="shelves"]')).toBeVisible();
    await expect(page.locator('[data-more-action="tags"]')).toBeVisible();
    await expect(page.locator('[data-more-action="surprise"]')).toBeVisible();
    await expect(page.locator('.more-mode [data-mode-btn]')).toHaveCount(3);
    await expect(page.locator('#btn-open-public-view')).toHaveCount(0);
  });
});

test.describe('Seitenleiste: Regalauswahl', () => {
  test('Im Regale-Modus lässt sich ein Regal wählen und wieder auf alle zurücksetzen', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    const shelves = [
      { id: 's-fav', name: 'Favoriten', book_count: 2, is_pinned: true },
      { id: 's-next', name: 'Als Nächstes', book_count: 1, is_pinned: false },
    ];
    const books = fx.appBooks.map((b, i) => ({ ...b, shelf_ids: i < 2 ? ['s-fav'] : (i === 2 ? ['s-next'] : []) }));
    await page.route('**/api/shelves', (route) => route.fulfill({ json: shelves }));
    await page.route('**/api/books', (route) => route.fulfill({ json: books }));
    await page.goto('/app#/');
    const picker = page.locator('#sb-shelves');
    await page.locator('[data-sb-view="grid"]').click();
    await expect(picker).toBeHidden();
    await page.locator('[data-sb-view="shelves"]').click();
    await expect(picker).toBeVisible();
    await expect(picker.locator('[data-sb-shelf]')).toHaveCount(3);
    await expect(picker.locator('[data-sb-shelf="all"]')).toHaveAttribute('aria-pressed', 'true');
    await picker.locator('[data-sb-shelf="s-fav"]').click();
    await expect(picker.locator('[data-sb-shelf="s-fav"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#view-root .shelf-title', { hasText: 'Favoriten' }).first()).toBeVisible();
    await picker.locator('[data-sb-shelf="all"]').click();
    await expect(picker.locator('[data-sb-shelf="all"]')).toHaveAttribute('aria-pressed', 'true');
  });
});
