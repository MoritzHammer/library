import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// T27: Schnell-hinzufügen ein- und ausblendbar, pro Nutzer gespeichert.
// Standard: auf dem Desktop ausgeblendet, auf dem Handy (<= 960 px) eingeblendet. Eine gespeicherte Wahl gewinnt.

const isPhone = (page) => (page.viewportSize()?.width || 1280) <= 960;

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Desktop: standardmäßig ausgeblendet, Einblenden bleibt nach Neuladen erhalten', async ({ page }) => {
  test.skip(isPhone(page), 'Desktop-Standard');
  await page.goto('/app#/');
  const bar = page.locator('#quick-add-bar');
  const toggle = page.locator('#btn-quick-add-toggle');
  await expect(bar).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveAccessibleName('Schnell hinzufügen');

  await toggle.click();
  await expect(bar).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  await page.reload();
  await expect(page.locator('#view-root')).toContainText('Privatbuch 1');
  await expect(page.locator('#quick-add-bar')).toBeVisible();

  // Bibliothekssuche und Filter funktionieren unabhängig davon.
  await page.locator('#filter-q').fill('Privatbuch 12');
  await expect(page.locator('#view-root')).toContainText('Privatbuch 12');
  // Regulärer Hinzufügen-Weg bleibt vorhanden.
  await expect(page.locator('#btn-open-add')).toBeVisible();
});

test('Handy: standardmäßig eingeblendet, Ausblenden bleibt nach Neuladen erhalten', async ({ page }) => {
  test.skip(!isPhone(page), 'Handy-Standard');
  await page.goto('/app#/');
  const bar = page.locator('#quick-add-bar');
  const toggle = page.locator('#btn-quick-add-toggle');
  await expect(bar).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  await toggle.click();
  await expect(bar).toBeHidden();
  await page.reload();
  await expect(page.locator('#view-root')).toContainText('Privatbuch 1');
  await expect(page.locator('#quick-add-bar')).toBeHidden();
  // Auf dem Handy gibt es keinen Upload-Knopf im Header und in der Schnellleiste mehr.
  await expect(page.locator('#btn-open-add')).toBeHidden();
  await expect(page.locator('#menu-btn')).toBeVisible();
});

test('Eingabe bleibt beim Einklappen erhalten, Tastatur bedienbar', async ({ page }) => {
  await page.goto('/app#/');
  const bar = page.locator('#quick-add-bar');
  const toggle = page.locator('#btn-quick-add-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', /true|false/);
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await expect(bar).toBeVisible();
  await page.locator('#quick-add-input').fill('Dune');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(bar).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(bar).toBeVisible();
  await expect(page.locator('#quick-add-input')).toBeFocused();
  await expect(page.locator('#quick-add-input')).toHaveValue('Dune');
});

test('Einstellung gilt pro Nutzer', async ({ page }) => {
  await page.goto('/app#/');
  const bar = page.locator('#quick-add-bar');
  const toggle = page.locator('#btn-quick-add-toggle');
  // Standard des Geräts: Desktop ausgeblendet, Handy eingeblendet. Die Wahl kehrt ihn um.
  const defaultVisible = isPhone(page);
  await toggle.click();
  if (defaultVisible) await expect(bar).toBeHidden();
  else await expect(bar).toBeVisible();

  // Anderer Nutzer im selben Browser hat keine gespeicherte Wahl und bekommt den Standard.
  await page.route('**/api/me', (route) => route.fulfill({ json: { username: 'lisa', display_name: 'Lisa', auth_mode: 'single', is_admin: false, sync_status: {} } }));
  await page.reload();
  await expect(page.locator('#view-root')).toContainText('Privatbuch 1');
  if (defaultVisible) await expect(bar).toBeVisible();
  else await expect(bar).toBeHidden();
});
