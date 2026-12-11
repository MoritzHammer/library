import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// T27: Schnell-hinzufügen ein- und ausblendbar, pro Nutzer gespeichert.

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Standard sichtbar, ausblenden bleibt nach Neuladen erhalten', async ({ page }) => {
  await page.goto('/app#/');
  const bar = page.locator('#quick-add-bar');
  const toggle = page.locator('#btn-quick-add-toggle');
  await expect(bar).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toHaveAccessibleName('Schnell hinzufügen');

  await toggle.click();
  await expect(bar).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await page.reload();
  await expect(page.locator('#view-root')).toContainText('Privatbuch 1');
  await expect(page.locator('#quick-add-bar')).toBeHidden();

  // Bibliothekssuche und Filter funktionieren unabhängig davon.
  await page.locator('#filter-q').fill('Privatbuch 12');
  await expect(page.locator('#view-root')).toContainText('Privatbuch 12');
  // Regulärer Hinzufügen-Weg bleibt vorhanden.
  const add = testInfoIsMobile(page) ? page.locator('#menu-btn') : page.locator('#btn-open-add');
  await expect(add).toBeVisible();
});

test('Eingabe bleibt beim Einklappen erhalten, Tastatur bedienbar', async ({ page }) => {
  await page.goto('/app#/');
  await page.locator('#quick-add-input').fill('Dune');
  const toggle = page.locator('#btn-quick-add-toggle');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#quick-add-bar')).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#quick-add-bar')).toBeVisible();
  await expect(page.locator('#quick-add-input')).toBeFocused();
  await expect(page.locator('#quick-add-input')).toHaveValue('Dune');
});

test('Einstellung gilt pro Nutzer', async ({ page }) => {
  await page.goto('/app#/');
  await page.locator('#btn-quick-add-toggle').click();
  await expect(page.locator('#quick-add-bar')).toBeHidden();
  // Anderer Nutzer im selben Browser sieht die Leiste wieder.
  await page.route('**/api/me', (route) => route.fulfill({ json: { username: 'lisa', display_name: 'Lisa', auth_mode: 'single', is_admin: false, sync_status: {} } }));
  await page.reload();
  await expect(page.locator('#view-root')).toContainText('Privatbuch 1');
  await expect(page.locator('#quick-add-bar')).toBeVisible();
});

function testInfoIsMobile(page) {
  return (page.viewportSize()?.width || 1280) < 700;
}
