import { test, expect } from 'playwright/test';
import fs from 'node:fs';
import { mockApi } from './mock-api.mjs';

const TITLES = [
  'Der Zauberberg (Ungekürzte Ausgabe mit einem sehr langen Untertitel über mehrere Zeilen)',
  'Früchte des Zorns', 'Ärger und Übermut', 'Kurze Geschichte', 'Dune', 'Die Wolke', 'Sapiens',
  'Der Name der Rose', 'Hamlet', 'Stolz und Vorurteil', 'Emma', 'Ein Buch', 'Faust', 'Krieg und Frieden',
];

/** Statistik-Antwort mit echten Zahlen; `n` steuert die Zahl der Bücher im Jahr. */
function statsFor(year, n = 14) {
  const y = Number(year) || 2026;
  const books = TITLES.slice(0, n).map((title, i) => ({
    id: `b${i}`, title, authors: [i % 2 ? 'Thomas Mann' : 'Zoë Önder'], page_count: 200 + i * 30,
    rating: 10 - (i % 6), started_at: `${y}-01-02`, finished_at: `${y}-${String((i % 12) + 1).padStart(2, '0')}-10`,
    has_cover: false, cover_version: 1,
  }));
  const monthly = Array.from({ length: n ? 12 : 0 }, (_, i) => ({ month: `${y}-${String(i + 1).padStart(2, '0')}`, books: (i * 7) % 4, pages: 100 }));
  return {
    year: y, mode: 'finished', available_years: [y, y - 1],
    goal: { year: y, target_books: 20, target_pages: null, target_authors: null, target_genres: null, target_continents: null },
    goal_progress: { year: y, books_read: n, pages_read: n * 300 },
    totals: {
      total_books: n, read_books: n, reading_books: 0, unread_books: 0, abandoned_books: 0, books_with_files: 0,
      books_without_files: n, period_books_read: n, period_pages_read: n * 300, all_time_pages_read: n * 300,
      distinct_authors_read: 2, distinct_genres_read: 3, distinct_continents_read: 0, avg_rating: 4.2,
      avg_pages_per_book: 300, avg_days_per_book: 9, pages_per_day: 40,
      longest_book: n ? { id: 'b0', title: books[0].title, value: 1000 } : null,
      shortest_book: n ? { id: 'b1', title: 'Kurz', value: 96 } : null,
      fastest_read: n ? { id: 'b2', title: 'Ein sehr schnelles Buch', value: 2 } : null,
    },
    monthly,
    genres: n ? [{ name: 'Roman', books: 7, pages: 1000, avg_rating: 4 }, { name: 'Krimi', books: 4, pages: 800, avg_rating: 3 }, { name: 'Sachbuch', books: 3, pages: 500, avg_rating: 4 }] : [],
    ratings: [], authors: n ? [{ name: 'Thomas Mann', books: 7, pages: 2000, avg_rating: 4 }, { name: 'Zoë Önder', books: 3, pages: 900, avg_rating: 3 }] : [],
    continents: [], uncached_authors: 0,
    reading_dna: { archetype: 'Test', archetype_hint: '', top_genres: [], length_buckets: [], decades: [], favorite_decade: null, avg_pages: 300, avg_rating: 4, pace_pages_per_day: 40 },
    backlog: { unread_books: 0, unread_pages: 0, unread_books_with_pages: 0, estimated_years: null, basis_pages_per_day: 25 },
    recent_finished: books,
  };
}

function activityFor(year, n = 14) {
  const daily = Array.from({ length: 30 }, (_, i) => ({
    date: `${year}-03-${String(i + 1).padStart(2, '0')}`, pages: 10, minutes: n ? 25 : 0, entries: 1, level: 2, estimated: false,
  }));
  return { year, today: `${year}-12-31`, today_pages: 0, today_minutes: 0, today_entries: 0, current_streak: 3, longest_streak: n ? 12 : 0, total_reading_days: n ? 30 : 0, daily, recent: [], book_speeds: [] };
}

let mode = { n: 14, minutes: true };

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: [] });
  mode = { n: 14, minutes: true };
  await page.route(/\/api\/stats(\?|$)/, (r) => {
    const year = new URL(r.request().url()).searchParams.get('year');
    return r.fulfill({ json: statsFor(year && year !== 'all' ? year : 2026, mode.n) });
  });
  await page.route(/\/api\/activity(\?|$)/, (r) => {
    const year = new URL(r.request().url()).searchParams.get('year');
    const data = activityFor(year && year !== 'all' ? year : 2026, mode.n);
    if (!mode.minutes) data.daily = data.daily.map((d) => ({ ...d, minutes: 0 }));
    return r.fulfill({ json: data });
  });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

async function openReview(page, year = '2026') {
  await page.goto(`/app#/stats`);
  await page.locator('#stats-year').selectOption(year);
  await page.locator('#btn-year-review').click();
  await expect(page.locator('#modal-body .yr-track')).toBeVisible();
}

test('Jahresrückblick öffnet als Bilderserie mit 5 bis 7 Bildern und Zähler', async ({ page }) => {
  await openReview(page);
  const count = await page.locator('#modal-body .yr-slide').count();
  expect(count).toBeGreaterThanOrEqual(5);
  expect(count).toBeLessThanOrEqual(7);
  await expect(page.locator('#modal-body [data-yr-pos]')).toHaveText(`1 von ${count}`);
  await page.locator('#modal-body [data-yr-next]').click();
  await expect(page.locator('#modal-body [data-yr-pos]')).toHaveText(`2 von ${count}`);
  await page.locator('#modal-body [data-yr-prev]').click();
  await expect(page.locator('#modal-body [data-yr-pos]')).toHaveText(`1 von ${count}`);
});

test('Pfeiltasten blättern im Karussell', async ({ page }) => {
  await openReview(page);
  const count = await page.locator('#modal-body .yr-slide').count();
  await page.locator('#modal-body [data-yr-viewer]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#modal-body [data-yr-pos]')).toHaveText(`2 von ${count}`);
});

test('Speichern lädt ein 1080 x 1350 PNG herunter', async ({ page }) => {
  await openReview(page);
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#modal-body [data-yr-save]').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('jahresrueckblick-2026-1.png');
  const path = await download.path();
  const head = fs.readFileSync(path).subarray(0, 24);
  expect(head.subarray(12, 16).toString('ascii')).toBe('IHDR');
  expect(head.readUInt32BE(16)).toBe(1080);
  expect(head.readUInt32BE(20)).toBe(1350);
});

test('Alle speichern lädt jedes Bild einzeln', async ({ page }) => {
  await openReview(page);
  const count = await page.locator('#modal-body .yr-slide').count();
  const names = [];
  page.on('download', (d) => names.push(d.suggestedFilename()));
  await page.locator('#modal-body [data-yr-all]').click();
  await expect(page.locator('#modal-body [data-yr-status]')).toHaveText(`${count} Bilder gespeichert.`, { timeout: 15000 });
  expect(names).toHaveLength(count);
});

test('Esc schließt den Dialog und gibt den Fokus an den Knopf zurück', async ({ page }) => {
  await openReview(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal-backdrop')).toBeHidden();
  await expect(page.locator('#btn-year-review')).toBeFocused();
});

test('Wenig Daten: weniger Bilder, keine erfundenen Folien', async ({ page }) => {
  mode = { n: 1, minutes: false };
  await page.route(/\/api\/stats(\?|$)/, (r) => r.fulfill({ json: { ...statsFor(2026, 1), totals: { ...statsFor(2026, 1).totals, longest_book: null, shortest_book: null, fastest_read: null }, genres: [], authors: [], recent_finished: [] } }));
  await openReview(page);
  const count = await page.locator('#modal-body .yr-slide').count();
  expect(count).toBe(4);
});

test('Kein Buch im Jahr: kurzer leerer Zustand statt Bilder', async ({ page }) => {
  mode = { n: 0, minutes: false };
  await page.goto('/app#/stats');
  await page.locator('#btn-year-review').click();
  await expect(page.locator('#modal-body .yr-empty')).toContainText('Noch keine gelesenen Bücher');
  await expect(page.locator('#modal-body .yr-slide')).toHaveCount(0);
});

test('Ohne gewähltes Jahr erklärt der Dialog, was fehlt', async ({ page }) => {
  await page.goto('/app#/stats');
  await page.locator('#stats-year').selectOption('all');
  await page.locator('#btn-year-review').click();
  await expect(page.locator('#modal-body .yr-empty')).toContainText('Wähle oben ein Jahr');
});

test('Handy: Dialog passt in die Breite, Knöpfe mindestens 44 px', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'nur Handy');
  await openReview(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  for (const sel of ['[data-yr-prev]', '[data-yr-next]', '[data-yr-save]', '[data-yr-all]']) {
    const box = await page.locator(`#modal-body ${sel}`).boundingBox();
    expect(box.height, sel).toBeGreaterThanOrEqual(44);
  }
});
