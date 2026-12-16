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
    await expect(page).toHaveURL(/#\/settings\/general\?sec=sec-hintergrund$/);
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
    await expect(page.locator('#btn-open-tools')).toHaveAttribute('href', '#/settings/general');
  });

  test('Mobil: Drawer enthält Aktionen, Schnellzugriff und Profil-Menü', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Mobil-Drawer');
    await page.goto('/app#/');
    await page.locator('#menu-btn').click();
    const drawer = page.locator('#app-sidebar');
    await expect(drawer).toBeVisible();
    await expect(drawer.locator('#btn-surprise')).toBeVisible();
    await expect(drawer.locator('#btn-manage-shelves')).toBeVisible();
    await expect(drawer.locator('#gs-input')).toBeVisible();
    await expect(drawer.locator('.user-menu-slot--mob [data-um-toggle]')).toBeVisible();
    await expect(page.locator('#btn-open-public-view')).toHaveCount(0);
  });
});
