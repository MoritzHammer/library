import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// T16: Werke und Ausgaben. Ausgaben bleiben eigene Bücher; Verbinden und Trennen ändern nur die Gruppe.

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Detailseite: Ausgabe aus dem eigenen Bestand hinzufügen und wieder trennen', async ({ page }) => {
  await page.goto('/app#/book/b1?teil=verwaltung');
  await page.locator('#detail-editions-fold > summary').click();
  const panel = page.locator('#detail-editions-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Weitere Ausgaben');
  await expect(panel).toContainText('Eine Ausgabe');
  await expect(panel).toContainText('Zusammenführen');

  await panel.locator('#edition-search').fill('Privatbuch 2');
  await panel.locator('#edition-results').getByRole('button', { name: 'Verbinden' }).click();
  await expect(panel).toContainText('2 Ausgaben');
  await expect(panel.locator('[data-edition-id="b2"]')).toBeVisible();

  // Die Ausgabe bleibt als eigenes Buch erhalten und ist weiterhin öffnbar.
  await page.goto('/app#/book/b2?teil=verwaltung');
  await page.locator('#detail-editions-fold > summary').click();
  await expect(page.locator('#detail-editions-panel')).toContainText('2 Ausgaben');

  await page.locator('#detail-editions-panel [data-ed-detach="b2"]').click();
  await expect(page.locator('#detail-editions-panel')).toContainText('Eine Ausgabe');
});

test('Bücherübersicht: Ausgaben zusammenfassen zeigt eine Karte je Werk mit Zähler', async ({ page }) => {
  await page.goto('/app#/book/b1?teil=verwaltung');
  await page.locator('#detail-editions-fold > summary').click();
  const panel = page.locator('#detail-editions-panel');
  await panel.locator('#edition-search').fill('Privatbuch 3');
  await panel.locator('#edition-results').getByRole('button', { name: 'Verbinden' }).click();
  await expect(panel).toContainText('2 Ausgaben');

  await page.goto('/app#/');
  await page.locator('#filter-q').fill('Privatbuch');
  const grid = page.locator('#overview-book-grid');
  await expect(grid.locator('.book-card')).toHaveCount(12);
  await expect(grid.locator('.badge--work')).toHaveCount(0);

  // Option ist standardmäßig aus und wird pro Nutzer gespeichert.
  await page.evaluate(() => localStorage.setItem('mh_group_editions:tester', '1'));
  await page.reload();
  await page.locator('#filter-q').fill('Privatbuch');
  await expect(grid.locator('.book-card')).toHaveCount(11);
  await expect(grid.locator('.badge--work')).toHaveText('2 Ausgaben');

  // Suche wirkt vor dem Zusammenfassen: Nur Buch 3 passt, also steht Buch 3 stellvertretend auf der Karte.
  await page.locator('#filter-q').fill('Privatbuch 3');
  await expect(grid.locator('.book-card')).toHaveCount(1);
  await expect(grid.locator('.book-card').first()).toHaveAttribute('data-card-id', 'b3');
  await expect(grid.locator('.badge--work')).toHaveText('2 Ausgaben');
});
