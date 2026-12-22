import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const NEW = ['week', 'month', 'compare', 'weekdays', 'unread', 'rated', 'due', 'added'];
// Dienstag, 22.12.2026. Montag fehlt in der Antwort des Servers, weil dort nichts eingetragen ist.
const daily = [
  ['2026-12-10', 60], ['2026-12-15', 180], ['2026-12-16', 4], ['2026-12-17', 38],
  ['2026-12-18', 4], ['2026-12-19', 48], ['2026-12-20', 94], ['2026-12-22', 52],
].map(([date, pages]) => ({ date, pages, minutes: 0, entries: 1, estimated: false, level: 2 }));

test('Lesewoche zeigt sieben Kalendertage, neue Widgets rendern ohne Überlauf', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.setFixedTime(new Date('2026-12-22T13:00:00+01:00'));
  await mockApi(page, { unknown: [] });
  await page.route('**/api/activity**', (r) => r.fulfill({ json: { ...fx.activityFor(), today: '2026-12-22', today_pages: 52, daily } }));
  await page.route('**/api/me/widgets', (r) => r.fulfill({ json: { layout: NEW.map((id) => ({ id, size: ['week', 'compare', 'weekdays', 'unread'].includes(id) ? 's' : 'm' })) } }));
  const b = { ...fx.appBooks[0], has_cover: false, wishlist_rank: null };
  await page.route('**/api/books', (r) => r.fulfill({ json: [
    { ...b, id: 'a', title: 'Bestes Buch', status: 'read', rating: 9, finished_at: '2026-12-01', ownership: 'physical' },
    { ...b, id: 'b', title: 'Leihbuch', status: 'unread', ownership: 'library', library_due_at: '2026-12-24', finished_at: null },
    { ...b, id: 'c', title: 'Stapelbuch', status: 'unread', ownership: 'physical', finished_at: null, page_count: 400 },
  ] }));
  await page.goto('/app#/dashboard');
  const week = page.locator('[data-widget-id="week"]');
  await expect(week.locator('.dash-bar-col .meta-label')).toHaveText(['Mi', 'Do', 'Fr', 'Sa', 'So', 'Mo', 'Di']);
  await expect(week.locator('.dash-w-big')).toContainText('240');
  await expect(page.locator('[data-widget-id="compare"] .dash-w-big')).toContainText('0 Seiten'); // 240 gegen 240
  await expect(page.locator('[data-widget-id="weekdays"] .dash-w-big')).toContainText('Dienstag');
  await expect(page.locator('[data-widget-id="due"]')).toContainText('in 2 Tagen fällig');
  await expect(page.locator('[data-widget-id="rated"]')).toContainText('Bestes Buch');
  await expect(page.locator('.dash-w-error')).toHaveCount(0);
  const clipped = await page.locator('.dash-w-body').evaluateAll((els) => els
    .filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)
    .map((e) => e.closest('[data-widget-id]').dataset.widgetId));
  expect(clipped).toEqual([]);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${testInfo.project.name}.png`, fullPage: true });
  expect(errors).toEqual([]);
});

test('Statuswechsel auf der Buchseite schickt keine alte Priorität mehr mit', async ({ page }) => {
  await mockApi(page, { unknown: [] });
  const book = { ...fx.appBooks[0], id: 'p1', status: 'unread', ownership: 'physical', wishlist_rank: 8, has_cover: false, finished_at: null, files: [], shelf_ids: [] };
  await page.route('**/api/books/p1', (r) => r.fulfill({ json: book }));
  const puts = [];
  await page.route('**/api/books/p1/reading', (r) => {
    puts.push(r.request().postDataJSON());
    return r.fulfill({ json: { ...book, ...puts.at(-1) } });
  });
  await page.goto('/app#/book/p1?teil=lesen');
  await page.locator('#status-seg [data-st="reading"]').click();
  await expect.poll(() => puts.length).toBeGreaterThan(0);
  expect(puts[0].status).toBe('reading');
  expect(puts[0].wishlist_rank).toBeNull();
});
