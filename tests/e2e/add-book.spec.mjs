import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// Ein Weg zum neuen Buch: „+ Buch“ in der Kopfzeile. Die zweite Eingabeleiste darunter gibt es nicht mehr.
test('„+ Buch“ steht in der Kopfzeile und öffnet den Dialog, Suche und Filter bleiben unabhängig', async ({ page, isMobile }) => {
  await mockApi(page);
  await page.goto('/app#/');
  await expect(page.locator('#view-root')).toContainText('Privatbuch 1');
  await expect(page.locator('#quick-add-bar, #btn-quick-add-toggle')).toHaveCount(0);
  if (isMobile) {
    await expect(page.locator('#menu-btn')).toBeHidden();
    await expect(page.locator('#filter-q')).toHaveAttribute('placeholder', 'In deinen Büchern suchen …');
  }
  await page.locator('#filter-q').fill('Privatbuch 12');
  await expect(page.locator('#view-root')).toContainText('Privatbuch 12');

  await page.locator('#btn-open-add').click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
