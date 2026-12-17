// Wechselt der Nutzer weiter, während eine Ansicht noch lädt, darf deren späte Antwort
// die neue Ansicht nicht überschreiben.
import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const bookId = encodeURIComponent(fx.appBooks[0].id);
const SLOW = [
  '#/', '#/dashboard', '#/stats', '#/quotes', '#/circle', '#/circle/reads/1',
  '#/discover', '#/textsuche', `#/book/${bookId}`, '#/booklist/test-list/1', `#/read/${bookId}/1`,
];

for (const start of SLOW) {
  test(`Einstellungen bleiben stehen, wenn ${start.replace(bookId, 'ID')} noch lädt`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    await mockApi(page, { unknown: [] });
    await page.goto('/app#/mehr');
    await expect(page.locator('.more-view, .more-group, [data-more-action]').first()).toBeVisible();

    // Ab jetzt antwortet die API erst auf Freigabe.
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/**', async (route) => { await gate; await route.fallback(); });

    await page.evaluate((h) => { location.hash = h; }, start);
    await page.waitForTimeout(100);
    await page.evaluate(() => { location.hash = '#/settings'; });
    await expect(page.locator('.settings-layout')).toBeVisible();
    release();
    await page.waitForTimeout(600);
    await expect(page.locator('.settings-layout')).toBeVisible();
    expect(errors).toEqual([]);
  });
}
