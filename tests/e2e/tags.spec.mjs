import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

// Legt Tags und Zuordnungen über die gemockte API an (der Mock läuft auch für fetch aus der Seite).
async function seedTags(page) {
  await page.goto('/app#/');
  await page.evaluate(async () => {
    const send = (url, body, method = 'POST') => fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => r.json());
    const krimi = await send('/api/tags', { name: 'Krimi', color: '#1d4ed8' });
    const sommer = await send('/api/tags', { name: 'Sommer', color: '#a16207' });
    await send('/api/books/b1/tags', { tag_ids: [krimi.id] }, 'PUT');
    await send('/api/books/b2/tags', { tag_ids: [krimi.id, sommer.id] }, 'PUT');
    await send('/api/books/b3/tags', { tag_ids: [sommer.id] }, 'PUT');
  });
  await page.reload();
}

async function openTagsDialog(page) {
  const action = page.locator('[data-sb-action="tags"]');
  // Nach dem Reload erst warten, bis Seitenleiste oder Menü-Knopf sichtbar sind (sonst Race).
  await expect(page.locator('[data-sb-action="tags"]:visible, #menu-btn:visible').first()).toBeVisible();
  if (!(await action.isVisible())) await page.locator('#menu-btn').click();
  await action.click();
  await expect(page.locator('#modal-title')).toHaveText('Tags verwalten');
}

// Die Filterleiste ist standardmäßig eingeklappt (Desktop und Handy).
async function openFilters(page) {
  if (!(await page.locator('#filter-tag').isVisible())) await page.locator('#btn-mobile-filters').click();
}

const cardTitles = (page) => page.locator('#overview-book-grid .book-card .book-title');

test.describe('Eigene Tags', () => {
  test('Tag anlegen, Duplikat abweisen und einem Buch zuweisen', async ({ page }) => {
    await page.goto('/app#/');
    await openTagsDialog(page);
    await page.locator('#tag-new-name').fill('Krimi');
    await page.locator('#tag-create-form [data-tag-color="#1d4ed8"]').click();
    await page.locator('#tag-create-form button[type="submit"]').click();
    await expect(page.locator('#modal-body')).toContainText('Krimi');

    await page.locator('#tag-new-name').fill('krimi');
    await page.locator('#tag-create-form button[type="submit"]').click();
    await expect(page.locator('#toast-stack')).toContainText('Ein Tag mit diesem Namen existiert bereits.');

    await page.keyboard.press('Escape');
    await page.goto('/app#/book/b1');
    const toggle = page.locator('[data-tag-toggle]', { hasText: 'Krimi' });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#book-genre-list .tag-chip', { hasText: 'Krimi' })).toBeVisible();
  });

  test('Filter nach Tag wirkt als UND und lässt sich entfernen', async ({ page }) => {
    await seedTags(page);
    await openFilters(page);
    await page.locator('#filter-tag').selectOption({ label: 'Krimi (2)' });
    await expect(cardTitles(page)).toHaveCount(2);
    await page.locator('#filter-tag').selectOption({ label: 'Sommer (2)' });
    await expect(cardTitles(page)).toHaveCount(1);
    await expect(cardTitles(page).first()).toHaveText('Privatbuch 2');
    await page.locator('[data-tag-remove]', { hasText: 'Sommer' }).click();
    await expect(cardTitles(page)).toHaveCount(2);
  });

  test('Suche findet Tags, #name sucht nur in Tags', async ({ page }) => {
    await seedTags(page);
    await page.locator('#filter-q').fill('#sommer');
    await expect(cardTitles(page)).toHaveCount(2);
    await page.locator('#filter-q').fill('#Krimi');
    await expect(cardTitles(page)).toHaveCount(2);
    await page.locator('#filter-q').fill('#privat');
    await expect(cardTitles(page)).toHaveCount(0);
    await page.locator('#filter-q').fill('sommer');
    await expect(cardTitles(page)).toHaveCount(2);
  });

  test('Sortierung nach Tag: alphabetisch nach erstem Tag, ohne Tag ans Ende', async ({ page }) => {
    await seedTags(page);
    await openFilters(page);
    await page.locator('#filter-sort').selectOption('tag');
    const titles = await cardTitles(page).allTextContents();
    expect(titles.slice(0, 3)).toEqual(['Privatbuch 1', 'Privatbuch 2', 'Privatbuch 3']);
    expect(titles.at(-1)).not.toBe('Privatbuch 1');
    expect(titles.indexOf('Privatbuch 4')).toBeGreaterThan(2);
  });

  test('Löschen nach Rückfrage entfernt den Tag und seine Zuordnungen', async ({ page }) => {
    await seedTags(page);
    await openTagsDialog(page);
    page.once('dialog', (d) => d.accept());
    await page.locator('.tag-manage-row', { hasText: 'Krimi' }).locator('[data-tag-delete]').click();
    await expect(page.locator('#modal-body .tag-manage-row')).toHaveCount(1);
    await expect(page.locator('#modal-body')).not.toContainText('Krimi');
  });

  test('Ohne /api/tags startet die App trotzdem', async ({ page }) => {
    await mockApi(page, { tagsFail: true, unknown: [] });
    await page.goto('/app#/');
    await expect(page.locator('.book-card').first()).toBeVisible();
    await expect(page.locator('#view-root')).not.toContainText('Verbindung fehlgeschlagen');
  });
});
