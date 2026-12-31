import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const { YEAR } = fx;

/** Wählbare Bücher: 12 im aktuellen Jahr, 1 im Vorjahr. `places` sind die gespeicherten Plätze je Jahr. */
async function mockTopTen(page, { places = {}, count = 12, fail = false } = {}) {
  const books = [
    ...Array.from({ length: count }, (_, i) => ({ year: YEAR, id: `b${i + 1}`, title: `Privatbuch ${i + 1}`, rating: i < 9 ? 10 - i : null })),
    ...(count ? [{ year: YEAR - 1, id: 'alt', title: 'Vorjahresbuch', rating: 8 }] : []),
  ].map((b) => ({ ...b, authors: ['Autor'], has_cover: false, cover_version: 0 }));
  await page.route('**/api/top-ten**', (route) => {
    const req = route.request();
    if (req.method() === 'PUT') {
      if (fail) return route.fulfill({ status: 500, json: { message: 'Kaputt.' } });
      places[Number(req.url().split('/').pop())] = req.postDataJSON().book_ids;
      return route.fulfill({ status: 204 });
    }
    const position = (b) => ((places[b.year] || []).indexOf(b.id) + 1) || null;
    return route.fulfill({ json: books.map((b) => ({ ...b, position: position(b) })).sort((a, b) => b.year - a.year || (a.position || 99) - (b.position || 99)) });
  });
  return places;
}

const mine = (page) => page.getByRole('region', { name: 'Deine Top 10' });
const rest = (page) => page.getByRole('region', { name: 'Zur Auswahl' }).getByRole('button');
const names = (page) => mine(page).getByRole('link').evaluateAll((links) => links.map((a) => a.getAttribute('aria-label')));
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.beforeEach(async ({ page }) => { await mockApi(page, { unknown: [] }); });

test('Von der Statistik aus wählen, ordnen, entfernen, zurückholen und Jahr wechseln', async ({ page, isMobile }) => {
  const places = await mockTopTen(page);
  await page.goto('/app#/stats');
  if (isMobile) await page.locator('[data-disc-section="lesejahr"] > summary').click();
  await page.getByRole('link', { name: 'Top 10 wählen' }).click();
  await expect(page).toHaveURL(new RegExp(`#/top\\?jahr=${YEAR}$`));
  await expect(rest(page)).toHaveCount(12);
  await expect(rest(page).first()).toHaveAccessibleName('Privatbuch 1 auf Platz 1');

  // Zwei schnelle Tipps hintereinander zählen beide.
  await page.getByRole('button', { name: 'Privatbuch 3 auf Platz 1' }).click();
  await page.getByRole('button', { name: 'Privatbuch 1 auf Platz 2' }).click();
  await expect.poll(() => names(page)).toEqual(['Platz 1: Privatbuch 3', 'Platz 2: Privatbuch 1']);
  await expect.poll(() => places[YEAR]).toEqual(['b3', 'b1']);

  await page.getByRole('button', { name: 'Top 10 ändern' }).click();
  await page.getByLabel('Platz von Privatbuch 1').selectOption('1');
  await expect.poll(() => names(page)).toEqual(['Platz 1: Privatbuch 1', 'Platz 2: Privatbuch 3']);
  await expect(page.getByLabel('Platz von Privatbuch 1')).toBeFocused();
  await expect.poll(() => places[YEAR]).toEqual(['b1', 'b3']);
  await page.getByRole('button', { name: 'Privatbuch 1 entfernen' }).click();
  await expect.poll(() => places[YEAR]).toEqual(['b3']);
  await page.locator('.toast', { hasText: 'entfernt' }).getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(() => places[YEAR]).toEqual(['b1', 'b3']);
  await page.locator('#modal-close').click();
  await expect(page.getByRole('button', { name: 'Top 10 ändern' })).toBeFocused();
  await expect.poll(() => names(page)).toEqual(['Platz 1: Privatbuch 1', 'Platz 2: Privatbuch 3']);

  await page.getByLabel('Jahr', { exact: true }).selectOption(String(YEAR - 1));
  await expect(rest(page)).toHaveAccessibleName('Vorjahresbuch auf Platz 1');
  await rest(page).click();
  await expect(page.getByText('Alles Gelesene ist dabei, 1 Buch.')).toBeVisible();
  await page.reload();
  await expect.poll(() => names(page)).toEqual(['Platz 1: Vorjahresbuch']);
  await page.locator('.detail-back').click();
  await expect(page).toHaveURL(/#\/stats$/);
});

test('Schlägt das Speichern fehl, bleibt die alte Auswahl', async ({ page }) => {
  await mockTopTen(page, { places: { [YEAR]: ['b1'] }, fail: true });
  await page.goto('/app#/top');
  await page.getByRole('button', { name: 'Privatbuch 2 auf Platz 2' }).click();
  await expect(page.locator('.toast', { hasText: 'Kaputt.' })).toBeVisible();
  await expect.poll(() => names(page)).toEqual(['Platz 1: Privatbuch 1']);
  await expect(rest(page)).toHaveCount(11);
});

test('Ohne gelesene Bücher steht ein Hinweis', async ({ page }) => {
  await mockTopTen(page, { count: 0 });
  await page.goto('/app#/top');
  await expect(page.getByText('Noch nichts zu wählen')).toBeVisible();
});

test('Volle Liste: nichts läuft über, Bild lässt sich speichern', async ({ page }, testInfo) => {
  await mockTopTen(page, { places: { [YEAR]: Array.from({ length: 10 }, (_, i) => `b${i + 1}`) } });
  await page.addInitScript(() => { navigator.canShare = () => false; });
  if (testInfo.project.name === 'mobile-390') await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/app#/top');
  await expect(page.getByText('Alle zehn Plätze sind vergeben.')).toBeVisible();
  await expect(rest(page)).toHaveCount(2);
  await expect(rest(page).first()).toBeDisabled();
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'Top 10 ändern' }).click();
  await expect(page.locator('.top-row')).toHaveCount(10);
  expect(await page.locator('#modal-body').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.locator('#modal-close').click();
  await page.getByRole('button', { name: 'Top 10 teilen' }).click();
  await expect(page.getByRole('img', { name: new RegExp(`^Meine Top 10 Bücher ${YEAR}: Privatbuch 1, `) })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Bild speichern' }).click();
  expect((await download).suggestedFilename()).toBe(`top-10-buecher-${YEAR}.png`);
});
