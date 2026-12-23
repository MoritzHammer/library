import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const BOOK = { ...fx.appBooks[0], id: 'r1', title: 'Papierbuch', authors: ['Kim Beispiel'], status: 'reading', page_count: 300, current_page: 40, finished_at: null, has_cover: false, shelf_ids: [], reading_time: { total_minutes: 300, left_minutes: 260, finish_date: '2027-01-05', estimated: false } };
const DAILY = [['2026-12-20', 94], ['2026-12-22', 52]].map(([date, pages]) => ({ date, pages, minutes: 0, entries: 1, estimated: false, level: 2 }));

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-22T13:00:00+01:00'));
  await mockApi(page, { unknown: [] });
  await page.route('**/api/books', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: [BOOK] }) : r.fallback()));
  await page.route('**/api/activity?**', (r) => r.fulfill({ json: { ...fx.activityFor(), today: '2026-12-22', today_pages: 52, today_entries: 1, daily: DAILY } }));
  await page.route('**/api/me/widgets', (r) => r.fulfill({ json: { layout: [{ id: 'week', size: 's' }, { id: 'today', size: 's' }, { id: 'reading', size: 'l' }, { id: 'restzeit', size: 'm' }] } }));
});

test('Seite direkt auf der Übersicht eintragen', async ({ page }, testInfo) => {
  const sent = [];
  await page.route('**/api/books/r1/page', (r) => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { ...BOOK, current_page: 62 } }); });
  await page.goto('/app#/dashboard');
  const form = page.locator('[data-page-form="r1"]');
  await form.locator('input').fill('301');
  await form.getByRole('button', { name: 'Eintragen', exact: true }).click();
  await expect(page.locator('.toast').last()).toContainText('1 bis 300');
  expect(sent).toEqual([]);
  await form.locator('input').fill('62');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-dash-${testInfo.project.name}.png`, fullPage: true });
  await form.locator('input').press('Enter');
  await expect(page.locator('.toast').last()).toContainText('Seite 62 gespeichert');
  expect(sent).toEqual([{ page: 62 }]);
  await expect(page.locator('[data-widget-id="restzeit"]')).toContainText('Fertig etwa 05/01/2027');
});

test('Balken antippen: Eintrag korrigieren, Tag wechseln, ergänzen; Übersicht lädt beim Schließen', async ({ page }, testInfo) => {
  let items = [{ id: 'l1', book_id: 'r1', book_title: 'Papierbuch', log_date: '2026-12-22', pages_read: 52, minutes_read: 0, source: 'page', note: null, created_at: '' }];
  const puts = [];
  const posts = [];
  let summaries = 0;
  page.on('request', (r) => { if (/\/api\/activity\?/.test(r.url())) summaries += 1; });
  await page.route('**/api/activity/day/*', (r) => r.fulfill({ json: r.request().url().endsWith('2026-12-22') ? items : [] }));
  await page.route('**/api/activity/l1', (r) => {
    puts.push(r.request().postDataJSON());
    items = [{ ...items[0], ...puts.at(-1) }];
    return r.fulfill({ json: items[0] });
  });
  await page.route('**/api/activity', (r) => { posts.push(r.request().postDataJSON()); return r.fulfill({ status: 201, json: {} }); });
  await page.goto('/app#/dashboard');
  const bars = page.locator('[data-widget-id="week"] [data-day-log]');
  await expect(bars).toHaveCount(7);
  await bars.last().click();
  const dialog = page.locator('.modal-dialog');
  await expect(dialog).toContainText('Dienstag, 22/12/2026');
  await dialog.getByRole('button', { name: 'Papierbuch bearbeiten' }).click();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-log-${testInfo.project.name}.png` });
  await dialog.locator('[name="pages"]').fill('30');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(dialog.locator('.day-log-row')).toContainText('30 Seiten');
  expect(puts).toEqual([{ book_id: 'r1', log_date: '2026-12-22', pages_read: 30, minutes_read: 0 }]);

  await dialog.getByRole('button', { name: 'Tag davor' }).click();
  await expect(dialog).toContainText('Montag, 21/12/2026');
  await expect(dialog).toContainText('nichts eingetragen');
  await dialog.getByRole('button', { name: 'Eintrag hinzufügen' }).click();
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Bitte Seiten oder Minuten');
  await dialog.locator('[name="pages"]').fill('25');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect.poll(() => posts).toEqual([{ book_id: null, log_date: '2026-12-21', pages_read: 25, minutes_read: 0, update_book_progress: false }]);
  const overflow = await dialog.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const before = summaries;
  await page.locator('#modal-close').click();
  await expect.poll(() => summaries).toBeGreaterThan(before);
});

test('Buchseite: Seiten lassen sich für gestern zählen', async ({ page }) => {
  await page.route('**/api/books/r1', (r) => r.fulfill({ json: { ...BOOK, files: [] } }));
  const puts = [];
  await page.route('**/api/books/r1/reading', (r) => { puts.push(r.request().postDataJSON()); return r.fulfill({ json: { ...BOOK, ...puts.at(-1) } }); });
  await page.goto('/app#/book/r1?teil=lesen');
  await page.locator('#activity-day [data-day="1"]').click();
  await page.locator('#input-curpage').fill('62');
  await page.locator('#input-curpage').press('Tab');
  await expect.poll(() => puts.at(-1)?.current_page).toBe(62);
  expect(puts.at(-1).activity_date).toBe('2026-12-21');
});

test('Buchseite: Alter Tab schickt seine Ausgangswerte mit und übernimmt den neueren Stand', async ({ page }) => {
  const own = { ...BOOK, rating: null, notes: '' };
  await page.route('**/api/books/r1', (r) => r.fulfill({ json: { ...own, files: [] } }));
  const puts = [];
  // Der Server kennt inzwischen Seite 180 und eine Notiz vom Handy.
  await page.route('**/api/books/r1/reading', (r) => {
    puts.push(r.request().postDataJSON());
    return r.fulfill({ json: { ...own, current_page: 180, notes: 'Vom Handy', rating: puts.at(-1).rating } });
  });
  await page.goto('/app#/book/r1?teil=lesen');
  await page.locator('#btn-rate-plus').click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].current_page).toBe(40);
  expect(puts[0].base.current_page).toBe(40);
  expect(puts[0].base.rating).toBe(null);
  await expect(page.locator('#input-curpage')).toHaveValue('180');
  await expect(page.locator('#input-notes')).toHaveValue('Vom Handy');
  await page.locator('#btn-rate-plus').click();
  await expect.poll(() => puts.length).toBe(2);
  expect(puts[1].base).toMatchObject({ current_page: 180, notes: 'Vom Handy', rating: 6 });
  expect(puts[1].rating).toBe(7);
});
