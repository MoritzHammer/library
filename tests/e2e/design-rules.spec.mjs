import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// Regeln aus DESIGN.md, die sich messen lassen: kein Glas und keine Pillen im Inhalt, ein Hauptknopf.
const VIEWS = ['#/dashboard', '#/', '#/discover', '#/quotes', '#/stats', '#/tagebuch', '#/teilen', '#/mehr', '#/settings/darstellung', '#/settings/bibliothek', '#/settings/geraete'];

test.beforeEach(async ({ page }) => { await mockApi(page, { unknown: [] }); });

for (const view of VIEWS) {
  test(`Umschalter und Knöpfe sind kantig und ohne Glas: ${view}`, async ({ page }) => {
    await page.goto(`/app${view}`);
    await expect(page.locator('#main h1').first()).toBeVisible();
    await page.waitForTimeout(300);
    const bad = await page.locator('#main').evaluate((main) => [...main.querySelectorAll('.seg-group, .seg-group button, .mode-switch, .mode-switch button, .btn, .quote-cat-chip, .search-chip')]
      .filter((el) => {
        const s = getComputedStyle(el);
        return parseFloat(s.borderTopLeftRadius) > 4 || (s.backdropFilter && s.backdropFilter !== 'none');
      })
      .map((el) => el.className || el.textContent.trim()));
    expect(bad).toEqual([]);
  });
}

test('Einstellungen: höchstens ein Hauptknopf sichtbar, aktiver Modus markiert, Zurück nur am Handy', async ({ page }, testInfo) => {
  for (const view of ['bibliothek', 'geraete']) {
    await page.goto(`/app#/settings/${view}`);
    await expect(page.locator('#main h1').first()).toBeVisible();
    await page.waitForTimeout(300);
    expect(await page.locator('#main .btn--primary:visible').count(), view).toBeLessThanOrEqual(1);
  }
  await page.goto('/app#/settings/darstellung');
  await expect(page.locator('#sec-darstellung [data-theme="day"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.settings-back')).toBeVisible({ visible: testInfo.project.name === 'mobile-390' });
});
