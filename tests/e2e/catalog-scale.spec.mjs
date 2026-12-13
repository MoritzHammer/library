import { test, expect } from 'playwright/test';
import { me } from './fixtures.mjs';

// T12: Katalogwachstum mit 350 Fixture-Buechern, inkrementellem Rendern und voller Suche/Zaehlung.

const GENRES = ['Science-Fiction', 'Fantasy', 'Krimi', 'Sachbuch', 'Klassiker', 'Geschichte', 'Biografie', 'Thriller'];

function buildScaleBooks(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `scale-${i + 1}`,
    title: `Skala-Buch ${String(i + 1).padStart(4, '0')}`,
    subtitle: i % 3 === 0 ? 'Ausgabe' : null,
    authors: [`Autor ${String((i % 80) + 1).padStart(2, '0')}`],
    isbn13: `97831614${String(i).padStart(5, '0')}`,
    page_count: 180 + (i % 400),
    published_date: '2024-05-15',
    language: 'de',
    series: i % 10 < 3 ? `Reihe ${Math.floor(i / 10)}` : null,
    series_index: i % 10 < 3 ? (i % 10) + 1 : null,
    has_cover: false,
    cover_version: 0,
    genres: [GENRES[i % GENRES.length], GENRES[(i + 3) % GENRES.length]],
    formats: i % 5 === 0 ? [] : ['epub'],
    shelf_ids: i % 4 === 0 ? ['sh-fav'] : i % 5 === 1 ? ['sh-kin'] : [],
    status: i % 20 === 0 ? 'reading' : i % 2 === 0 ? 'read' : 'unread',
    ownership: i % 10 === 0 ? 'none' : 'digital',
    rating: i % 2 === 0 ? 8 : null,
    current_page: i % 20 === 0 ? 120 : null,
    added_at: '2025-05-15',
    created_at: `2025-05-15T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
    is_private: false,
    wishlist_rank: i % 10 === 0 ? (i % 10) + 1 : null,
    read_count: 0,
    is_shared: false,
    is_mine: true,
  }));
}

const SCALE_SHELVES = [
  { id: 'sh-wl', name: 'Wunschliste', is_pinned: false, is_default: true, book_count: 35 },
  { id: 'sh-fav', name: 'Favoriten', is_pinned: true, is_default: false, book_count: 88 },
  { id: 'sh-kin', name: 'Kindle', is_pinned: true, is_default: false, book_count: 70 },
  { id: 'sh-sach', name: 'Sachbuch', is_pinned: false, is_default: false, book_count: 40 },
];

test('Inkrementelles Rendern haelt DOM-Budget ein und sucht ueber gesamten Bestand (T12)', async ({ page }) => {
  const books = buildScaleBooks(350);
  await page.route('**/api/**', (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/api/me') return route.fulfill({ json: { ...me, wishlist_shelf_id: 'sh-wl' } });
    if (p === '/api/books') return route.fulfill({ json: books });
    if (p === '/api/shelves') return route.fulfill({ json: SCALE_SHELVES });
    if (p === '/api/quotes') return route.fulfill({ json: [] });
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto('/app#/');
  await expect(page.locator('#overview-book-grid .book-card')).toHaveCount(24);
  await expect(page.locator('#overview-content')).toContainText('350 Einträge');
  const shelvesElems = await page.evaluate(() => document.querySelectorAll('*').length);
  expect(shelvesElems).toBeLessThanOrEqual(2500);

  // Nachladen im Regale-Raster haengt naechste Karten inkrementell an und setzt Fokus.
  await page.locator('#overview-grid-more').click();
  await expect(page.locator('#overview-book-grid .book-card')).toHaveCount(84);
  await expect(page.locator('#overview-book-grid .book-card').nth(24).locator('a, button').first()).toBeFocused();

  // Raster-Ansicht startet mit 120 Karten und bleibt im DOM-Budget.
  const gridBtn = page.locator('[data-view="grid"]');
  if (!(await gridBtn.isVisible())) {
    await page.locator('#btn-mobile-filters').click();
  }
  await gridBtn.click();
  await expect(page.locator('#overview-book-grid .book-card')).toHaveCount(120);
  await expect(page.locator('#overview-content')).toContainText('350 von 350');
  const gridElems = await page.evaluate(() => document.querySelectorAll('*').length);
  expect(gridElems).toBeLessThanOrEqual(2500);

  // Suche findet ein Buch ausserhalb der ersten 120 Karten und behaelt den Fokus.
  const search = page.locator('#filter-q');
  await search.fill('Skala-Buch 0349');
  await expect(page.locator('#overview-content')).toContainText('1 von 350');
  await expect(page.locator('#overview-book-grid .book-card')).toHaveCount(1);
  await expect(search).toBeFocused();
});
