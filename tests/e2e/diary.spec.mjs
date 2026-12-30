import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const year = now.getFullYear();
const today = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const entry = (id, title, finished_on, rating = null) => ({ id, title, authors: ['Kim Beispiel'], page_count: 320, has_cover: false, cover_version: 0, finished_on, rating });

const FEW = [
  entry('b1', 'Privatbuch 1', '2026-02-14', 9),
  entry('b2', 'Privatbuch 2', '2026-02-03'),
  entry('b3', 'Privatbuch 3', '2026-01-31', 6),
  entry('b1', 'Privatbuch 1', '2024-02-29', 10),
];
const mock = (page, json, status = 200) => page.route('**/api/diary', (route) => route.fulfill({ status, json }));
const titles = (page) => page.locator('.diary-row .list-row-title').allTextContents();
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.beforeEach(async ({ page }) => { await mockApi(page, { unknown: [] }); });

test('Von „Mehr“ oder oben ins Tagebuch, nach Monaten, filtern, zum Buch und zurück', async ({ page }, testInfo) => {
  await mock(page, FEW);
  if (testInfo.project.name === 'mobile-390') {
    await page.goto('/app#/mehr');
    await page.locator('.more-row', { hasText: 'Tagebuch' }).click();
    await expect(page.locator('#mobile-bottom-nav a[data-tab="mehr"]')).toHaveAttribute('aria-current', 'page');
  } else {
    await page.goto('/app#/');
    await page.locator('.nav-tab[data-tab="tagebuch"]').click();
    await expect(page.locator('.nav-tab[data-tab="tagebuch"]')).toHaveAttribute('aria-current', 'page');
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Tagebuch' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Februar 2026', 'Januar 2026', 'Februar 2024']);
  expect(await titles(page)).toEqual(['Privatbuch 1', 'Privatbuch 2', 'Privatbuch 3', 'Privatbuch 1']);
  await expect(page.locator('.diary-row').first()).toHaveAccessibleName(/Beendet am 14\/02\/2026.*Privatbuch 1.*4,5 ★/);

  await page.getByLabel('Jahr', { exact: true }).selectOption('2026');
  await page.getByLabel('Bewertung').selectOption('8');
  await expect(page.getByLabel('Bewertung')).toBeFocused();
  await expect(page.getByText('1 von 4 Einträge')).toBeVisible();
  await page.locator('.diary-row').click();
  await expect(page).toHaveURL(/#\/book\/b1$/);
  await page.goBack();
  await expect(page).toHaveURL(/#\/tagebuch\?jahr=2026&sterne=8$/);
  await expect(page.locator('.diary-row')).toHaveCount(1);

  await page.getByLabel('Jahr', { exact: true }).selectOption('2024');
  await page.getByLabel('Bewertung').selectOption('0');
  await page.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await expect(page).toHaveURL(/#\/tagebuch$/);
  await expect(page.locator('.diary-row')).toHaveCount(4);

  await page.locator('[data-diary-view="cover"]').click();
  await expect(page.locator('.diary-grid .poster-card')).toHaveCount(4);
  await page.reload();
  await expect(page.locator('.diary-grid .poster-card')).toHaveCount(4);
});

test('Lange Verläufe laden stückweise, auch nach Zurück; nichts läuft über', async ({ page }, testInfo) => {
  const many = Array.from({ length: 150 }, (_, i) => entry(`b${(i % 12) + 1}`, `Ein Buch mit einem ziemlich langen Titel ${i + 1}`, `${2025 - Math.floor(i / 12)}-${pad(12 - (i % 12))}-15`, 7));
  await mock(page, many);
  if (testInfo.project.name === 'mobile-390') await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/app#/tagebuch');
  await expect(page.locator('.diary-row')).toHaveCount(60);
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'Weitere 60 anzeigen' }).click();
  await expect(page.locator('.diary-row')).toHaveCount(120);
  await expect(page.locator('.diary-row').nth(60)).toBeFocused();
  await page.locator('.diary-row').nth(100).click();
  await expect(page).toHaveURL(/#\/book\//);
  await expect(page.locator('.diary-row')).toHaveCount(0);
  await page.goBack();
  await expect(page.locator('.diary-row')).toHaveCount(120);
  await expect(page.locator('.diary-row').nth(100)).toBeInViewport();
  await page.getByRole('button', { name: 'Weitere 30 anzeigen' }).click();
  await expect(page.locator('.diary-row')).toHaveCount(150);
  await expect(page.locator('[data-more]')).toHaveCount(0);
  await page.locator('[data-diary-view="cover"]').click();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
});

test('Kopfzeile: alle Ziele passen auch auf 961 px', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Desktop');
  await mock(page, FEW);
  await page.setViewportSize({ width: 961, height: 768 });
  await page.goto('/app#/tagebuch');
  await expect(page.locator('[data-circle-nav]').first()).toBeVisible();
  const right = await page.locator('#btn-sidebar-toggle').evaluate((el) => el.getBoundingClientRect().right);
  expect(right).toBeLessThanOrEqual(961);
});

test('Rückblick auf denselben Tag, nur ohne Filter', async ({ page }) => {
  await mock(page, [entry('b1', 'Heute', `${year}-${today}`), entry('b2', 'Damals', `${year - 4}-${today}`, 8), entry('b3', 'Noch früher', `${year - 8}-${today}`)]);
  await page.goto('/app#/tagebuch');
  const memory = page.getByRole('region', { name: 'Heute vor 4 Jahren' });
  await expect(memory.getByRole('link')).toHaveCount(1);
  await expect(memory).toContainText('Damals');
  await page.getByLabel('Bewertung').selectOption('8');
  await expect(memory).toHaveCount(0);
});

test('Leer und bei einem Fehler steht ein Hinweis', async ({ page }) => {
  await mock(page, []);
  await page.goto('/app#/tagebuch');
  await expect(page.getByText('Noch nichts eingetragen')).toBeVisible();
  await page.unroute('**/api/diary');
  await mock(page, { message: 'Kaputt.' }, 500);
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Kaputt.');
});
