import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { YEAR, GOAL_TARGET, appBooks, publicLibraryBooks } from './fixtures.mjs';

const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Öffentliche Bibliothek', () => {
  test('Trefferzahl folgt Suche, Besitzfilter und Sortierung (T02)', async ({ page }) => {
    const total = publicLibraryBooks.length;
    await page.goto('/u/anna');
    const count = page.locator('#pub-library-count');
    const search = page.locator('#pub-filter-q');
    await expect(count).toHaveText(`${total} von ${total}`);

    await search.fill('gibt es nicht');
    await expect(count).toHaveText(`0 von ${total}`);
    await expect(page.locator('#pub-library-grid')).toContainText('Keine Bücher');
    await expect(search).toBeFocused();

    await search.fill('dune');
    await expect(count).toHaveText(`1 von ${total}`);
    await expect(page.locator('#pub-library-grid .book-grid > *')).toHaveCount(1);

    await search.fill('');
    await expect(count).toHaveText(`${total} von ${total}`);

    // Besitzfilter "Bücherei" zusammen mit Suche.
    const libraryOwned = publicLibraryBooks.filter((b) => b.ownership === 'library');
    await page.locator('[data-pub-own="library"]').click();
    await expect(page.locator('[data-pub-own="library"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(count).toHaveText(`${libraryOwned.length} von ${total}`);
    await search.fill('testbuch 04');
    const expected = libraryOwned.filter((b) => b.title.toLowerCase().includes('testbuch 04')).length;
    await expect(count).toHaveText(`${expected} von ${total}`);
    await expect(search).toBeFocused();

    // Sortierung ändert die Trefferzahl nicht und behält die Suche.
    await page.locator('#pub-sort').selectOption('title');
    await expect(count).toHaveText(`${expected} von ${total}`);
    await expect(search).toHaveValue('testbuch 04');
  });

  test('Direkter Buchlink lädt die Buchansicht', async ({ page }) => {
    await page.goto('/u/anna/book/pub-1');
    await expect(page.locator('#view-root')).toContainText('Dune');
    await expect(page.locator('#view-root')).toContainText('Frank Herbert');
    await page.reload();
    await expect(page.locator('#view-root')).toContainText('Dune');
  });

  test('Unbekannter Buchlink zeigt Hinweis statt Buchdaten', async ({ page }) => {
    await page.goto('/u/anna/book/gibt-es-nicht');
    await expect(page.getByText('Dieses Buch ist nicht öffentlich verfügbar.')).toBeVisible();
  });
});

test.describe('App', () => {
  test('Jahresziel ist in Dashboard und Statistik gleich (T01)', async ({ page, isMobile }) => {
    const doneThisYear = appBooks.filter((b) => b.finished_at.startsWith(String(YEAR))).length;
    expect(doneThisYear).toBeLessThan(appBooks.length);

    await page.goto('/app#/dashboard');
    const goalKpi = page.locator('[data-widget-id="goal"] .dash-figure');
    await expect(goalKpi).toContainText(new RegExp(`${doneThisYear}\\s*von ${GOAL_TARGET}`));

    await page.goto('/app#/stats');
    if (isMobile) await page.locator('[data-disc-section="ziele"] > summary').click();
    await expect(page.getByText(`Bücher: ${doneThisYear} von ${GOAL_TARGET}`)).toBeVisible();
  });

  test('Mobile Navigation: fünf Ziele unten, Mehr enthält den Rest', async ({ page }, testInfo) => {
    await page.goto('/app#/');
    await expect(page.locator('#view-root')).toContainText('Privatbuch 1');
    await expect(page.locator('#view-root .alert-box')).toHaveCount(0);
    if (!isMobile(testInfo)) {
      await expect(page.locator('#menu-btn')).toBeHidden();
      await expect(page.locator('.nav-tab[data-tab="stats"]')).toBeVisible();
      return;
    }
    const bar = page.locator('#mobile-bottom-nav');
    await expect(bar).toBeVisible();
    for (const name of ['Übersicht', 'Bücher', 'Suche', 'Entdecken', 'Mehr']) {
      await expect(bar.getByRole('link', { name, exact: true })).toBeVisible();
    }
    await expect(bar.locator('a')).toHaveCount(5);
    await expect(page.locator('#app-sidebar')).toBeHidden();
    await expect(page.locator('#menu-btn')).toBeHidden();
    await expect(page.locator('#btn-open-add')).toBeVisible();

    await bar.getByRole('link', { name: 'Mehr', exact: true }).click();
    await expect(page).toHaveURL(/#\/mehr$/);
    await expect(bar.locator('a[data-tab="mehr"]')).toHaveAttribute('aria-current', 'page');
    await page.locator('.more-row[href="#/stats"]').click();
    await expect(page).toHaveURL(/#\/stats$/);
    await expect(bar.locator('a[data-tab="mehr"]')).toHaveAttribute('aria-current', 'page');
    await bar.locator('a[data-tab="dashboard"]').click();
    await expect(page).toHaveURL(/#\/dashboard$/);
  });
});

test.describe('Logo und Favicon (T30)', () => {
  test('Favicon folgt dem App-Thema', async ({ page }, testInfo) => {
    await page.goto('/app#/');
    const fav = page.locator('#favicon-svg');
    await expect(page.locator('.logo .brand-mark')).toBeVisible();
    // T74: Darstellung liegt in der Seitenleiste, auf dem Handy unter „Mehr“.
    const scope = isMobile(testInfo) ? (await page.locator('#mobile-bottom-nav a[data-tab="mehr"]').click(), '.more-mode') : '#sb-display';
    await page.locator(`${scope} [data-theme="night"]`).click();
    await expect(fav).toHaveAttribute('href', /icon-dark\.svg/);
    await page.locator(`${scope} [data-theme="day"]`).click();
    await expect(fav).toHaveAttribute('href', /icon-light\.svg/);
  });

  test('Ausgelieferte Icons sind erreichbar, Rohdateien nicht', async ({ request }) => {
    for (const p of ['/icons/icon.svg', '/icons/icon-light.svg', '/icons/icon-dark.svg', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png', '/favicon.svg']) {
      expect((await request.get(p)).status(), p).toBe(200);
    }
    expect((await request.get('/icons/new/icons.txt')).status()).toBe(404);
  });
});

for (const locale of ['de-DE', 'en-US']) {
  test.describe(`Datumsformat TT/MM/JJJJ (T20, ${locale})`, () => {
    test.use({ locale });

    test('Dashboard und öffentliche Karten', async ({ page }) => {
      const { activityFor, publicLibraryBooks: books } = await import('./fixtures.mjs');
      const [y, m, d] = activityFor().today.split('-');
      await page.goto('/app#/dashboard');
      await expect(page.locator('.page-head-titles .meta-label').first()).toContainText(`${d}/${m}/${y}`);

      await page.goto('/u/anna');
      // Startmenge ist begrenzt (T08): gesuchte Karte per Suche einblenden.
      await page.locator('#pub-filter-q').fill(books[0].title);
      const [ay, am, ad] = books[0].added_at.split('-');
      await expect(page.locator('#pub-library-grid')).toContainText(`${ad}/${am}/${ay}`);
      await expect(page.locator('#pub-library-grid')).not.toContainText(`${ad}.${am}.${ay}`);
    });
  });
}

test.describe('Feeds entfernt (T23)', () => {
  test('Alter Feed-Link führt zu Entdecken, Navigation ohne Feeds', async ({ page }) => {
    await page.route('**/api/discover/**', (route) => route.fulfill({ json: { mood: 'all', favorite_authors: [], top_genres: [], from_library: [], co_readers: [] } }));
    let feedApiCalls = 0;
    await page.route('**/api/feeds**', (route) => { feedApiCalls += 1; return route.fulfill({ status: 404, json: {} }); });
    await page.goto('/app#/feeds');
    await expect(page).toHaveURL(/#\/discover$/);
    await expect(page.locator('[data-tab="feeds"]')).toHaveCount(0);
    await expect(page.locator('#view-root .alert-box')).toHaveCount(0);
    expect(feedApiCalls).toBe(0);
    // Bücher bleiben erhalten.
    await page.goto('/app#/');
    await expect(page.locator('#view-root')).toContainText('Privatbuch 1');
  });
});
