import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// T86: Lesezeit pro Buch auf Karten (Overlay), Detailseite und Sortierung „Kurze Bücher zuerst“.

function book(id, o = {}) {
  return {
    id, title: `Buch ${id}`, subtitle: null, authors: ['Autorin Test'], isbn13: null,
    page_count: 300, page_count_source: 'metadata', published_date: '2024-01-01', language: 'de',
    series: null, series_index: null, has_cover: false, cover_version: 1, genres: [], formats: ['epub'],
    shelf_ids: [], tags: [], status: 'unread', ownership: 'digital', rating: null, current_page: null,
    added_at: '2025-05-15', created_at: '2025-05-15T10:00:00Z', is_private: false,
    wishlist_rank: null, read_count: 0, is_shared: false, is_mine: true, reading_time: null,
    ...o,
  };
}

const BOOKS = [
  book('t1', {
    title: 'Lang und laufend', status: 'reading', current_page: 90,
    reading_time: { total_minutes: 150, left_minutes: 130, finish_date: '2027-01-10', estimated: false },
  }),
  book('t2', {
    title: 'Kurz und geschätzt', status: 'unread', page_count: 120,
    reading_time: { total_minutes: 40, left_minutes: 40, finish_date: '2027-01-02', estimated: true },
  }),
  book('t3', { title: 'Ohne Seitenzahl', page_count: null, reading_time: null }),
];

async function openWith(page, books = BOOKS, prefs = { overlays: ['progress', 'time'] }) {
  await page.addInitScript((p) => {
    if (!localStorage.getItem('bib_cover_prefs')) localStorage.setItem('bib_cover_prefs', JSON.stringify(p));
  }, prefs);
  await mockApi(page, { unknown: [] });
  await page.route('**/api/books', (route) => route.fulfill({ json: books }));
  await page.goto('/app#/');
  await expect(page.locator('#overview-book-grid .book-card, .shelf-row .book-card').first()).toBeVisible();
}

test('Formatierung der Lesezeit', async ({ page }) => {
  await page.goto('/app#/');
  const out = await page.evaluate(async () => {
    const m = await import('/js/reading-time.js');
    return {
      min: m.formatMinutes(45),
      hours: m.formatMinutes(360),
      mixed: m.formatMinutes(130),
      short: m.readingTimeShort({ total_minutes: 150, left_minutes: 130 }),
      total: m.readingTimeShort({ total_minutes: 150, left_minutes: null }),
      none: m.readingTimeShort(null),
    };
  });
  expect(out).toEqual({
    min: '45 Min.', hours: '6 Std.', mixed: '2 Std. 10 Min.',
    short: 'noch 2 Std. 10 Min.', total: 'ca. 2 Std. 30 Min.', none: '',
  });
});

test('Overlay zeigt Restzeit nur bei Büchern mit Seitenzahl', async ({ page }) => {
  await openWith(page);
  const card = page.locator('.book-card[data-card-id="t1"]').first();
  await expect(card.locator('.cover-time')).toHaveAttribute('data-time', 'noch 2 Std. 10 Min.');
  await expect(page.locator('.book-card[data-card-id="t3"] .cover-time')).toHaveCount(0);
});

test('Overlay ist ausgeblendet, solange die Einstellung aus ist', async ({ page }) => {
  await openWith(page, BOOKS, { overlays: ['progress'] });
  const card = page.locator('.book-card[data-card-id="t1"] .cover-time').first();
  await expect(card).toHaveCount(1);
  await expect(card).toBeHidden();
});

test('Sortierung „Kurze Bücher zuerst“ nach Gesamtzeit', async ({ page }) => {
  await openWith(page);
  // Das Sortierfeld liegt im Filter-Bereich und ist nicht immer sichtbar; die Auswahl wird direkt gesetzt.
  await page.locator('#filter-sort').evaluate((el) => {
    el.value = 'time_short';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const ids = await page.locator('#overview-book-grid .book-card').evaluateAll((els) => els.map((e) => e.dataset.cardId));
  expect(ids.indexOf('t2')).toBeLessThan(ids.indexOf('t1'));
  expect(ids.indexOf('t1')).toBeLessThan(ids.indexOf('t3'));
});

test('Detailseite zeigt Lesezeit mit Fertig-Datum und Schätzungshinweis', async ({ page }) => {
  await openWith(page);
  await page.route('**/api/books/t2', (route) => route.fulfill({
    json: {
      ...BOOKS[1], files: [], series_books: [], rating_history: [], sessions: [], quotes: [],
      suggested_by: [], description: null, publisher: null, isbn10: null, annas_md5: null,
      notes: null, updated_at: '2026-01-01T10:00:00Z', internal_visibility: 'private',
    },
  }));
  await page.goto('/app#/book/t2');
  const cell = page.locator('.meta-cell', { hasText: 'Lesezeit' });
  await expect(cell).toContainText('ca. 40 Min.');
  await expect(cell).toContainText('geschätzt');
});
