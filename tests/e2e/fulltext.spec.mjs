import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { me } from './fixtures.mjs';

const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');

const bookHit = (over = {}) => ({
  book_id: 'b-wurm',
  title: 'Der Bücherwurm',
  authors: ['Ada Muster'],
  has_cover: false,
  cover_version: 0,
  chapter_count: 2,
  stellen: [
    {
      chapter_idx: 3,
      chapter_title: 'Kapitel <Vier>',
      file_id: 'f-wurm',
      text: 'Im Hof stand die Bücherei mit ihren <b>Fenstern</b>.',
      marks: [[17, 25]],
      chapter_start: 120,
      chapter_end: 129,
    },
  ],
  ...over,
});

function searchBody(extra = {}) {
  return { state: 'ready', indexing: false, query: 'Bücherei', total_books: 1, offset: 0, limit: 10, has_more: false, books: [bookHit()], ...extra };
}

async function mockFulltext(page, handler) {
  await page.route('**/api/search/fulltext**', async (route) => {
    const url = new URL(route.request().url());
    const body = await handler(url);
    if (body.__status) {
      return route.fulfill({ status: body.__status, contentType: 'application/json', body: JSON.stringify(body.json) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Textsuche in Büchern', () => {
  test('Treffer mit Ausschnitt und Hervorhebung, Klick öffnet den Reader an der Stelle', async ({ page }, testInfo) => {
    await mockFulltext(page, () => searchBody());
    await page.goto('/app#/textsuche?q=B%C3%BCcherei');
    const card = page.locator('.ft-book');
    await expect(card).toContainText('Der Bücherwurm');
    await expect(card).toContainText('2 Kapitel mit Treffer');
    // Ausschnitt ist escaped und die Trefferstelle ist <mark>, kein Server-HTML.
    await expect(card.locator('.ft-snippet mark')).toHaveText('Bücherei');
    await expect(card.locator('.ft-snippet b')).toHaveCount(0);
    await expect(card.locator('.ft-snippet')).toContainText('<b>Fenstern</b>');
    await expect(card.locator('.ft-chapter')).toHaveText('Kapitel <Vier>');
    const link = card.locator('a.ft-stelle');
    await expect(link).toHaveAttribute('href', '#/read/b-wurm/f-wurm?ch=3&find=120-129');
    await expect(page.locator('#ft-status')).toHaveText('1 Buch gefunden');
    if (!isMobile(testInfo)) {
      await expect(page.locator('#ft-input')).toHaveValue('Bücherei');
    }
  });

  test('Eingabe wird escaped und ohne Server-Fehler angezeigt', async ({ page }) => {
    await mockFulltext(page, () => ({ state: 'ready', indexing: false, query: '<img>', total_books: 0, offset: 0, limit: 10, has_more: false, books: [] }));
    await page.goto('/app#/textsuche?q=%3Cimg%3E');
    await expect(page.locator('#ft-status')).toContainText('Keine Treffer für „<img>“.');
    await expect(page.locator('#ft-results img')).toHaveCount(0);
  });

  test('Zustände: Noch nicht fertig, ausgeschaltet, keine Treffer, Fehler, offline', async ({ page }) => {
    let mode = 'indexing';
    await mockFulltext(page, () => {
      if (mode === 'indexing') return searchBody({ books: [], total_books: 0, indexing: true });
      if (mode === 'disabled') return { state: 'disabled', books: [], total_books: 0, has_more: false };
      return { __status: 500, json: { error: 'x', message: 'Fehler' } };
    });
    await page.goto('/app#/textsuche?q=Abc');
    await expect(page.locator('#ft-status')).toContainText('Die Suche wird noch aufgebaut');

    mode = 'disabled';
    await page.goto('/app#/textsuche?q=Xyz');
    await page.reload();
    await expect(page.locator('#ft-status')).toContainText('Die Textsuche ist ausgeschaltet');

    mode = 'error';
    await page.goto('/app#/textsuche?q=Fehler1');
    await page.reload();
    await expect(page.locator('#ft-status')).toContainText('Die Suche ist gerade nicht möglich');
  });

  test('Zu kurze Eingabe wird im Formular abgewiesen', async ({ page }) => {
    await mockFulltext(page, () => searchBody());
    await page.goto('/app#/textsuche');
    await page.locator('#ft-input').fill('ab');
    await page.locator('#ft-form button[type="submit"]').click();
    await expect(page.locator('#ft-status')).toContainText('Bitte mindestens 3 Zeichen eingeben.');
  });

  test('Offline zeigt einen klaren Hinweis', async ({ page }) => {
    await mockFulltext(page, () => searchBody());
    await page.goto('/app#/textsuche?q=offline');
    await expect(page.locator('#ft-input')).toBeVisible();
    // Netzwerkfehler für die Suche simulieren (Route später registriert, daher vorrangig).
    await page.route('**/api/search/fulltext**', (route) => route.abort('internetdisconnected'));
    await page.locator('#ft-input').fill('Offline Test');
    await page.locator('#ft-form button[type="submit"]').click();
    await expect(page.locator('#ft-status')).toContainText('Du bist offline');
  });

  test('Globale Suche bietet die Volltextsuche an', async ({ page }, testInfo) => {
    // Auf dem Handy liegt das Suchfeld in der Seitenleiste (Drawer); dort nicht geprüft.
    test.skip(isMobile(testInfo), 'globale Suche ist auf dem Handy im Drawer');
    await mockFulltext(page, () => searchBody());
    await page.goto('/app#/');
    const input = page.locator('#gs-input');
    await input.fill('Bücherei');
    await expect(page.locator('#gs-list')).toContainText('In Büchern suchen: Bücherei');
    await page.locator('#gs-list .gs-item', { hasText: 'In Büchern suchen' }).click();
    await expect(page).toHaveURL(/#\/textsuche\?q=B%C3%BCcherei$/);
    await expect(page.locator('.ft-book')).toContainText('Der Bücherwurm');
  });

  test('Admin-Schalter zeigt Status und schaltet die Suche aus', async ({ page }) => {
    const adminMe = { ...me, is_admin: true };
    await page.route('**/api/me', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(adminMe) }));
    let enabled = true;
    await mockFulltext(page, (url) => {
      if (url.pathname.endsWith('/status')) {
        return { enabled, indexed_books: 412, total_books: 500, index_bytes: 2621440, running: false, failed_files: 0, too_large_files: 0 };
      }
      if (url.pathname.endsWith('/enabled')) {
        enabled = false;
        return { enabled: false, indexed_books: 0, total_books: 500, index_bytes: 0, running: false, failed_files: 0, too_large_files: 0 };
      }
      return searchBody();
    });
    await page.goto('/app#/settings/verwaltung');
    const box = page.locator('#ft-enabled');
    await expect(page.locator('#ft-admin-status')).toContainText('412 von 500 Büchern erfasst');
    await expect(page.locator('#ft-admin-status')).toContainText('2,5 MB');
    await expect(box).toBeChecked();
    await box.uncheck();
    await expect(page.locator('#ft-admin-status')).toContainText('Ausgeschaltet');
    await expect(page.locator('#ft-rebuild')).toBeDisabled();
  });
});
