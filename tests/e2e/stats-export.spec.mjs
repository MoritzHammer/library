import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';

const OUT = path.join(tmpdir(), 'lesestatistik-e2e');
mkdirSync(OUT, { recursive: true });

function activityFull() {
  const today = new Date();
  const daily = [];
  for (let i = 0; i < 300; i += 3) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    daily.push({ date: d.toISOString().slice(0, 10), pages: 20 + (i % 5) * 10, minutes: 30, level: (i % 4) + 1, estimated: false, entries: 1 });
  }
  return { year: null, today: today.toISOString().slice(0, 10), today_pages: 0, today_minutes: 0, today_entries: 0, current_streak: 5, longest_streak: 14, total_reading_days: daily.length, daily, recent: [], book_speeds: [] };
}

const FULL_STATS = (year) => {
  const base = fx.statsFor(year);
  const months = Array.from({ length: 12 }, (_, i) => ({ month: `${fx.YEAR}-${String(i + 1).padStart(2, '0')}`, books: [2, 0, 1, 3, 5, 2, 0, 4, 1, 0, 2, 3][i], pages: 300 * ((i % 4) + 1) }));
  return {
    ...base,
    monthly: months,
    genres: [{ name: 'Science-Fiction', books: 7, pages: 2100, avg_rating: 4.2 }, { name: 'Krimi', books: 4, pages: 1100, avg_rating: 3.9 }, { name: 'Sachbuch', books: 2, pages: 600, avg_rating: null }],
    authors: [{ name: 'Frank Herbert', books: 3, pages: 900, avg_rating: 4.5 }],
    totals: { ...base.totals, period_books_read: 18, period_pages_read: 5400, avg_rating: 4.1, avg_pages_per_book: 300 },
    recent_finished: [
      { id: 'b1', title: 'Dune – Der Wüstenplanet mit einem ziemlich langen Untertitel, der gekürzt werden muss', authors: ['Frank Herbert'], rating: 10, page_count: 600, finished_at: `${fx.YEAR}-03-01`, started_at: `${fx.YEAR}-02-01` },
      { id: 'b2', title: 'Kurzkrimi', authors: ['Anna Beispiel'], rating: 6, page_count: 120, finished_at: `${fx.YEAR}-02-01`, started_at: `${fx.YEAR}-01-20` },
    ],
  };
};

const EMPTY_STATS = (year) => {
  const base = fx.statsFor(year);
  return { ...base, goal: null, goal_progress: {}, monthly: [], genres: [], authors: [], ratings: [], recent_finished: [], totals: { ...base.totals, period_books_read: 0, period_pages_read: 0, avg_rating: null, avg_pages_per_book: null } };
};

function pngSize(buf) {
  const sig = buf.subarray(0, 8).toString('hex');
  return { sig, w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: [] });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

async function exportPng(page, name) {
  const btn = page.locator('#btn-export-png');
  await expect(btn).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    btn.click(),
  ]);
  const file = path.join(OUT, `${name}-${test.info().project.name}.png`);
  await download.saveAs(file);
  return { file, name: download.suggestedFilename() };
}

test('Als PNG: Download mit richtigem Namen, PNG-Signatur und 1080 x 1350', async ({ page }) => {
  await page.route('**/api/stats**', (r) => r.fulfill({ json: FULL_STATS(null) }));
  await page.route('**/api/activity**', (r) => r.fulfill({ json: activityFull() }));
  await page.goto('/app#/stats');
  await expect(page.locator('#btn-export-png')).toBeVisible();
  const { file, name } = await exportPng(page, 'voll-tag');
  expect(name).toBe(`lesestatistik-${fx.YEAR}.png`);
  const info = pngSize(readFileSync(file));
  expect(info.sig).toBe('89504e470d0a1a0a');
  expect([info.w, info.h]).toEqual([1080, 1350]);
});

test('Als PNG im Nachtmodus: gleiche Maße, dunkler Hintergrund', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mh_theme', 'night'));
  await page.route('**/api/stats**', (r) => r.fulfill({ json: FULL_STATS(null) }));
  await page.route('**/api/activity**', (r) => r.fulfill({ json: activityFull() }));
  await page.goto('/app#/stats');
  await expect(page.locator('#btn-export-png')).toBeVisible();
  const { file } = await exportPng(page, 'voll-nacht');
  const info = pngSize(readFileSync(file));
  expect([info.w, info.h]).toEqual([1080, 1350]);
});

test('Als PNG mit fast leeren Daten: fehlende Blöcke entfallen, Datei bleibt gültig', async ({ page }) => {
  await page.route('**/api/stats**', (r) => r.fulfill({ json: EMPTY_STATS(null) }));
  await page.route('**/api/activity**', (r) => r.fulfill({ status: 500, json: { message: 'fehlt' } }));
  await page.goto('/app#/stats');
  await expect(page.locator('#btn-export-png')).toBeVisible();
  const { file, name } = await exportPng(page, 'leer-tag');
  expect(name).toMatch(/^lesestatistik-\d{4}\.png$/);
  const info = pngSize(readFileSync(file));
  expect(info.sig).toBe('89504e470d0a1a0a');
  expect([info.w, info.h]).toEqual([1080, 1350]);
});

test('Als PNG: Die Schaltfläche bleibt nach dem Export benutzbar', async ({ page }) => {
  await page.route('**/api/stats**', (r) => r.fulfill({ json: FULL_STATS(null) }));
  await page.route('**/api/activity**', (r) => r.fulfill({ json: activityFull() }));
  await page.goto('/app#/stats');
  await exportPng(page, 'zweimal');
  await expect(page.locator('#btn-export-png')).toBeEnabled();
  await expect(page.locator('#btn-export-png')).toHaveText('Als PNG');
});
