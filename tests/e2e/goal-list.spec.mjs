import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { YEAR } from './fixtures.mjs';

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
  // Die Buchseite ruft weitere, hier nicht gemockte Endpunkte auf; geprüft werden nur die der Leseliste.
  const own = testInfo.unknownApi.filter((p) => p.includes('/goals') || p.includes('goal-years'));
  expect(own, 'keine ungemockten Aufrufe der Leseliste').toEqual([]);
});

test('Leseliste zum Jahresziel: hinzufügen, Fortschritt, nächstes Jahr, entfernen', async ({ page, isMobile }) => {
  await page.goto('/app#/stats');
  if (isMobile) await page.locator('[data-disc-section="ziele"] > summary').click();
  const list = page.locator('#goal-list');
  await expect(list).toContainText(`Noch keine Bücher für ${YEAR} geplant`);

  // Buch 3 wurde in diesem Jahr beendet, Buch 8 im Vorjahr.
  for (const title of ['Privatbuch 3', 'Privatbuch 8']) {
    await list.locator('#btn-goal-list-add').click();
    await page.locator('#gl-search').fill(title);
    await page.locator('.goal-pick', { hasText: title }).first().click();
    // Bereits gewählte Bücher tauchen in der Suche nicht wieder auf.
    await page.locator('#gl-search').fill('');
    await page.locator('#gl-search').fill(title);
    await expect(page.locator('.goal-pick', { hasText: new RegExp(`^${title}\\b`) })).toHaveCount(0);
    await page.locator('#modal-close').click();
  }
  await expect(list.locator('.goal-list-item')).toHaveCount(2);
  await expect(list).toContainText('1 / 2 gelesen');
  await expect(list.locator('.goal-list-item.is-done')).toContainText('Privatbuch 3');

  // Nächstes Jahr hat eine eigene, leere Liste.
  await list.locator(`[data-gl-year="${YEAR + 1}"]`).click();
  await expect(list).toContainText(`Noch keine Bücher für ${YEAR + 1} geplant`);
  await list.locator(`[data-gl-year="${YEAR}"]`).click();
  await expect(list.locator('.goal-list-item')).toHaveCount(2);

  await list.locator('.goal-list-item', { hasText: 'Privatbuch 8' }).getByRole('button', { name: /entfernen/ }).click();
  await expect(list.locator('.goal-list-item')).toHaveCount(1);
  await expect(list).toContainText('1 / 1 gelesen');
});

test('Buchseite: Buch für nächstes Jahr vormerken', async ({ page }) => {
  await page.goto('/app#/book/b2');
  const toggle = page.locator(`[data-goal-year="${YEAR + 1}"]`);
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});
