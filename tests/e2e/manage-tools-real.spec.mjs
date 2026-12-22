import { test, expect } from 'playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Werkzeuge der Bibliothek gegen das echte Binary: Papierkorb, Zusammenführen, Aufteilen, Namen, Speicher, Angaben.
test.skip(!process.env.REAL_BINARY, 'Nur mit REAL_BINARY=1 gegen das echte Binary');
test.describe.configure({ mode: 'serial' });

const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `/tmp/shot-${name}.png`, fullPage: true }) : null);
const books = {};
const open = async (page, sec) => {
  await page.goto('/app#/settings/bibliothek');
  await page.locator(`#${sec} > summary`).click();
  return page.locator(`#${sec}`);
};
const pick = async (page, key, title) => {
  await page.locator(`#pick-search-${key}`).fill(title);
  await page.locator('.pick-hit', { hasText: title }).first().click();
};
const own = async (request) => (await (await request.get('/api/books')).json());
const byTitle = async (request, title) => (await own(request)).find((b) => b.title === title);

test.beforeAll(async ({ request }) => {
  await request.put('/api/me/onboarding', { data: { onboarding_done: true, tour_done: true } });
  const make = async (key, data) => {
    const res = await request.post('/api/books', { data });
    expect(res.ok()).toBeTruthy();
    books[key] = await res.json();
  };
  await make('a', { title: 'Werkzeug Alpha', authors: ['Stanisław Lem'], genres: ['Sci-Fi'] });
  await make('b', { title: 'Werkzeug Beta', authors: ['Lem, Stanislaw'], genres: ['Science Fiction'], page_count: 321 });
  const epub = join(mkdtempSync(join(tmpdir(), 'tools-')), 'test.epub');
  execFileSync('python3', ['support/make-epub.py', epub]);
  const up = await request.post(`/api/books/${books.b.id}/files`, {
    multipart: { file: { name: 'falsch.epub', mimeType: 'application/epub+zip', buffer: readFileSync(epub) } },
  });
  expect(up.ok(), await up.text()).toBeTruthy();
});

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.errors = [];
  page.on('pageerror', (e) => testInfo.errors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 500) testInfo.errors.push(`${r.status()} ${r.url()}`); });
});
test.afterEach(async ({}, testInfo) => { expect(testInfo.errors).toEqual([]); });
test.afterAll(async ({ request }) => {
  for (const b of await own(request)) if (/^(Werkzeug|Markierungstest)/.test(b.title)) await request.delete(`/api/books/${b.id}`);
  await request.delete('/api/trash');
});

test('Buch löschen und über die Meldung zurückholen', async ({ page, request }) => {
  await page.goto(`/app#/book/${books.a.id}?teil=verwaltung`);
  const del = page.locator('#btn-delete-book');
  await del.scrollIntoViewIfNeeded();
  await del.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Buch löschen', exact: true }).click();
  await expect(page.locator('.toast', { hasText: 'Buch gelöscht.' })).toBeVisible();
  expect((await request.get(`/api/books/${books.a.id}`)).status()).toBe(404);
  await page.locator('.toast-action', { hasText: 'Rückgängig' }).click();
  await expect(page.locator('.toast', { hasText: '„Werkzeug Alpha“ ist wieder da.' })).toBeVisible();
  await expect(page.locator('h1', { hasText: 'Werkzeug Alpha' })).toBeVisible();
});

test('Zusammenführen und im Papierkorb rückgängig machen', async ({ page, request }) => {
  await page.goto('/app#/settings/bibliothek');
  await pick(page, 'keep', 'Werkzeug Alpha');
  await pick(page, 'drop', 'Werkzeug Beta');
  await page.locator('[data-merge-run]').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Zusammenführen', exact: true }).click();
  await expect(page.locator('.toast', { hasText: 'Bücher zusammengeführt.' })).toBeVisible();
  let a = await (await request.get(`/api/books/${books.a.id}`)).json();
  expect(a.files).toHaveLength(1);
  expect(a.page_count).toBe(321);

  const sec = await open(page, 'sec-papierkorb');
  await expect(sec.locator('.tool-row')).toContainText('Zusammengeführt mit „Werkzeug Alpha“');
  await expect(sec.locator('.tool-row')).toContainText('noch 30 Tage');
  await shot(page, 'papierkorb');
  await sec.locator('[data-trash-restore]').click();
  await expect(sec).toContainText('Der Papierkorb ist leer.');
  a = await (await request.get(`/api/books/${books.a.id}`)).json();
  const b = await (await request.get(`/api/books/${books.b.id}`)).json();
  expect(a.files).toHaveLength(0);
  expect(a.page_count).toBeNull();
  expect(b.files).toHaveLength(1);
  const dl = await request.get(`/api/books/${b.id}/files/${b.files[0].id}/download`);
  expect(dl.ok(), 'Datei ist nach dem Wiederherstellen lesbar').toBeTruthy();
});

test('Buch aufteilen: Datei wird ein eigenes Buch', async ({ page, request }) => {
  const sec = await open(page, 'sec-aufteilen');
  await pick(page, 'split-source', 'Werkzeug Beta');
  await expect(sec.locator('[data-split-run]')).toBeDisabled();
  await sec.getByText('falsch.epub').click();
  await expect(page.locator('#split-title')).toHaveValue('Markierungstest');
  await expect(page.locator('#split-authors')).toHaveValue('Testautorin');
  await shot(page, 'aufteilen');
  await sec.locator('[data-split-run]').click();
  await expect(page.locator('.toast', { hasText: 'Verschoben nach „Markierungstest“.' })).toBeVisible();
  expect((await byTitle(request, 'Werkzeug Beta')).formats).toEqual([]);
  expect((await byTitle(request, 'Markierungstest')).formats).toEqual(['epub']);

  // Und zurück in das vorhandene Buch.
  await pick(page, 'split-source', 'Markierungstest');
  await sec.getByText('falsch.epub').click();
  await sec.locator('[data-split-mode="existing"]').click();
  await pick(page, 'split-target', 'Werkzeug Beta');
  await sec.locator('[data-split-run]').click();
  await expect(page.locator('.toast', { hasText: 'Verschoben nach „Werkzeug Beta“.' })).toBeVisible();
  expect((await byTitle(request, 'Werkzeug Beta')).formats).toEqual(['epub']);
});

test('Namen: Vorschlag zusammenlegen und frei umbenennen', async ({ page, request }) => {
  const sec = await open(page, 'sec-namen');
  await expect(sec.locator('[data-names-group]')).toHaveCount(1);
  await shot(page, 'namen');
  await sec.getByRole('radio', { name: /Stanisław Lem/ }).check();
  await sec.locator('[data-names-join]').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Übernehmen' }).click();
  await expect(sec.locator('[data-names-group]')).toHaveCount(0);
  expect((await byTitle(request, 'Werkzeug Beta')).authors).toEqual(['Stanisław Lem']);

  await sec.locator('[data-names-kind="genre"]').click();
  await expect(sec.locator('[data-names-group]')).toHaveCount(1);
  await sec.locator('.names-list input[value="Sci-Fi"]').check();
  await sec.locator('.names-list input[value="Science Fiction"]').check();
  await page.locator('#names-to').fill('Zukunft');
  await sec.getByRole('button', { name: '2 zusammenlegen' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.locator('.toast', { hasText: '2 Bücher geändert.' })).toBeVisible();
  expect((await byTitle(request, 'Werkzeug Alpha')).genres).toEqual(['Zukunft']);
});

test('Mehrfachbearbeitung: Angaben setzen', async ({ page, request }) => {
  await page.goto('/app#/');
  await page.locator('#btn-toggle-bulk').click();
  for (const key of ['a', 'b']) await page.locator(".book-card", { hasText: books[key].title }).first().click();
  await page.locator('#bulk-fields').click();
  await page.locator('#bf-series').fill('Werkzeugkiste');
  await page.locator('#bf-language').selectOption('en');
  await shot(page, 'angaben');
  await page.locator('#bulk-fields-form [type="submit"]').click();
  await expect(page.locator('.toast', { hasText: 'Angaben bei 2 Büchern gesetzt.' })).toBeVisible();
  const b = await byTitle(request, 'Werkzeug Beta');
  expect(b.series).toBe('Werkzeugkiste');
  expect(b.authors).toEqual(['Stanisław Lem']);
});

test('Speicher zeigt Dateien, Suche findet die Werkzeuge', async ({ page }) => {
  const sec = await open(page, 'sec-speicher');
  await expect(sec).toContainText('Buchdateien');
  await expect(sec).toContainText('Alle Dateien sind vorhanden.');
  await sec.getByText('Größte Dateien').click();
  await expect(sec.locator('.tool-row').first()).toBeVisible();
  await shot(page, 'speicher');
  await page.setViewportSize({ width: 390, height: 844 });
  for (const id of ['sec-aufteilen', 'sec-namen', 'sec-papierkorb']) await page.locator(`#${id} > summary`).click();
  await expect(page.locator('#sec-papierkorb')).toContainText('Der Papierkorb ist leer.');
  await shot(page, 'handy');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
