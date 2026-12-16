import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');

async function asAdmin(page) {
  await page.route('**/api/me', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ...fx.me, is_admin: true, open_public_requests: 0, features: {} }),
  }));
}

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Einstellungsseiten (T70, T62, T63)', () => {
  test('Tab heißt Übersicht, Bücher-Seite zeigt BÜCHER', async ({ page }, testInfo) => {
    await page.goto('/app#/');
    await expect(page.locator('#view-root h1.section-title')).toHaveText('BÜCHER');
    if (!isMobile(testInfo)) {
      await expect(page.locator('.nav-tab[data-tab="dashboard"]')).toHaveText('Übersicht');
    }
    await expect(page.locator('#mobile-bottom-nav a[data-tab="dashboard"]')).toHaveAttribute('aria-label', 'Übersicht');
  });

  test('Nicht-Admin sieht keine Admin-Abschnitte und keine Anfragen-Schaltfläche', async ({ page }) => {
    await page.goto('/app#/settings/general');
    await expect(page.locator('h1.section-title')).toHaveText('GENERELLE EINSTELLUNGEN');
    await expect(page.locator('#sec-admin-drops')).toHaveCount(0);
    await expect(page.locator('#sec-admin-jobs')).toHaveCount(0);
    await expect(page.getByText('ADMINISTRATION')).toHaveCount(0);
    await expect(page.locator('#settings-covers-slot')).toHaveCount(1);
    await page.goto('/app#/');
    await expect(page.locator('#btn-open-public-requests')).toHaveCount(0);
  });

  test('Admin sieht die Administration auf den generellen Einstellungen', async ({ page }) => {
    await asAdmin(page);
    await page.goto('/app#/settings/general');
    await expect(page.getByText('ADMINISTRATION')).toBeVisible();
    await expect(page.locator('#sec-admin-drops')).toHaveCount(1);
    await expect(page.locator('#sec-admin-jobs')).toHaveCount(1);
  });

  test('Profileinstellungen sind eigene Seite ohne aktiven Tab', async ({ page }) => {
    await page.goto('/app#/settings/profile');
    await expect(page.locator('h1.section-title')).toHaveText('PROFILEINSTELLUNGEN');
    await expect(page.locator('#sec-profil')).toBeVisible();
    await expect(page.locator('#sec-sync')).toBeVisible();
    await expect(page.locator('[aria-current="page"]')).toHaveCount(0);
    await expect(page.locator('#sec-darstellung [data-mode-btn]')).toHaveCount(3);
    await page.locator('.settings-back').first().click();
    await expect(page).toHaveURL(/#\/$/);
  });

  test('Profil: "Aktuell am Lesen öffentlich" ist eigene Option und wird gespeichert', async ({ page }) => {
    await mockApi(page);
    let sent = null;
    await page.route('**/api/me/settings', async (route) => {
      sent = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...sent, username: 'tester' }),
      });
    });
    await page.goto('/app#/settings/profile');
    const readBox = page.locator('#prof-public-reading');
    await expect(readBox).not.toBeChecked();
    await expect(page.locator('#profile-settings-form')).toContainText('Aktuell am Lesen öffentlich');
    await readBox.check();
    await expect(page.locator('#prof-visibility-summary')).toContainText('Aktuell am Lesen Öffentlich');
    await page.locator('#profile-settings-form button[type="submit"]').click();
    await expect.poll(() => sent?.public_reading).toBe(true);
    expect(sent.public_profile).toBe(true);
  });
});

test.describe('Konto in der Seitenleiste (T74)', () => {
  test('Name im Header öffnet die Seitenleiste beim Konto-Abschnitt', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Header');
    await page.goto('/app#/');
    await page.locator('#btn-sidebar-toggle').click();
    await expect(page.locator('#app-sidebar')).toBeHidden();
    await page.locator('.user-menu-slot--desk [data-um-open]').click();
    await expect(page.locator('#sb-account')).toBeVisible();
    await expect(page.locator('#sb-account a').first()).toBeFocused();
    await expect(page.locator('.user-pill-caret')).toHaveCount(0);
  });

  test('Profileinstellungen und Darstellung liegen in der Seitenleiste', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    await expect(page.locator('#sb-account [data-mode-btn]')).toHaveCount(3);
    await page.locator('#sb-account a', { hasText: 'Profileinstellungen' }).click();
    await expect(page).toHaveURL(/#\/settings\/profile$/);
    await expect(page.locator('h1.section-title')).toHaveText('PROFILEINSTELLUNGEN');
  });
});

test.describe('Hintergrund (T73)', () => {
  test('Stil und Intensität wirken sofort und bleiben nach Reload erhalten', async ({ page }) => {
    await page.goto('/app#/settings/general');
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'sanft');
    await page.locator('[data-bg-choice="warm"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'warm');
    await expect(page.locator('[data-bg-choice="warm"]')).toHaveAttribute('aria-pressed', 'true');
    const range = page.locator('#bg-intensity');
    await range.fill('80');
    await range.dispatchEvent('change');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'warm');
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--bg-int').trim())).toBe('80');
    await page.goto('/app#/settings/general');
    await page.locator('[data-bg-choice="schlicht"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'schlicht');
  });
});
