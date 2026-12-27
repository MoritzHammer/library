import { test, expect } from 'playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

// Weiterlesen auf der Seite, die im Buch eingetragen ist. Läuft nur gegen das echte Binary (REAL_BINARY=1).
test.skip(!process.env.REAL_BINARY, 'Nur mit REAL_BINARY=1 gegen das echte Binary');

const SENTENCES = 2000;
const make = fileURLToPath(new URL('./support/make-long-epub.py', import.meta.url));

/** Eigenes Buch je Test. Mit printed enthält das EPUB die Seitenzahlen der Druckausgabe. */
async function addBook(request, pages, { printed = false } = {}) {
  const title = `Weiterlesen ${Date.now()}`;
  const out = path.join(os.tmpdir(), `${title.replace(' ', '-')}.epub`);
  execFileSync('python3', [make, out, title, ...(printed ? ['seitenliste'] : [])]);
  const res = await request.post('/api/books/upload', {
    multipart: { file: { name: 'lang.epub', mimeType: 'application/epub+zip', buffer: readFileSync(out) } },
  });
  expect(res.ok()).toBeTruthy();
  const { id } = (await res.json())[0].outcome.book;
  const book = await (await request.get(`/api/books/${id}`)).json();
  const put = await request.put(`/api/books/${id}`, { data: { ...book, page_count: pages } });
  expect(put.ok(), await put.text()).toBeTruthy();
  return { id, url: `/app#/read/${id}/${book.files[0].id}` };
}

const setPage = async (request, id, page) => {
  const res = await request.put(`/api/books/${id}/reading`, { data: { status: 'reading', current_page: page } });
  expect(res.ok()).toBeTruthy();
};
const pageOf = async (request, id) => (await (await request.get(`/api/books/${id}`)).json()).current_page;

/** Nummer des ersten ganz sichtbaren Satzes im Kapitelrahmen. */
const topSentence = (page) => page.evaluate(() => {
  const frame = document.querySelector('#reader-content');
  if (!frame?.contentDocument?.body) return -1000;
  const walker = frame.contentDocument.createTreeWalker(frame.contentDocument.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    for (const hit of walker.currentNode.data.matchAll(/Satz (\d+)/g)) {
      const range = frame.contentDocument.createRange();
      range.setStart(walker.currentNode, hit.index);
      range.setEnd(walker.currentNode, hit.index + 9);
      if (range.getBoundingClientRect().top >= 0) return Number(hit[1]);
    }
  }
  return -1000;
});
const scrollFrame = (page, y) => page.evaluate((dy) => document.querySelector('#reader-content').contentWindow.scrollBy(0, dy), y);
const saved = (page) => expect(page.locator('#reader-sync')).toHaveText('Lesestand gespeichert');

for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`von Hand gesetzte Seite: Einstieg stimmt und Stand bleibt (${viewport.width}px)`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    const { id, url } = await addBook(request, 300);
    // Erst im Reader gewesen, damit ein altes Kapitel gespeichert ist.
    await page.goto(url);
    await saved(page);
    await page.goto('/app#/dashboard');

    for (const target of [70, 200, 12]) {
      await setPage(request, id, target);
      await page.goto(url);
      const first = Math.round(((target - 1) / 300) * SENTENCES);
      await expect.poll(async () => Math.abs((await topSentence(page)) - first)).toBeLessThanOrEqual(3);
      await expect(page.locator('#reader-pos')).toContainText(`Seite ${target} / 300`);
      await saved(page);
      await page.waitForTimeout(2500);
      expect(await pageOf(request, id)).toBe(target);
      await page.goto('/app#/dashboard');
    }
  });
}

test('Weiterlesen im Kapitel führt die Seite mit und steigt dort wieder ein', async ({ page, request }) => {
  const { id, url } = await addBook(request, 300);
  await setPage(request, id, 70);
  await page.goto(url);
  await expect.poll(() => topSentence(page)).toBeGreaterThan(400);
  await scrollFrame(page, 1500);
  await expect.poll(() => pageOf(request, id), { timeout: 8000 }).toBeGreaterThan(70);
  const sentence = await topSentence(page);
  const now = await pageOf(request, id);
  expect(Math.abs(now - (Math.floor((sentence / SENTENCES) * 300) + 1))).toBeLessThanOrEqual(1);

  // Schriftgröße ändern und Textansicht: Die Stelle bleibt.
  await page.locator('#reader-settings').click();
  await page.locator('[data-size-step="2"]').click();
  await page.keyboard.press('Escape');
  await expect.poll(async () => Math.abs((await topSentence(page)) - sentence)).toBeLessThanOrEqual(3);
  await page.locator('#reader-text-toggle').click();
  await expect(page.locator('.reader-text')).toBeVisible();
  await page.locator('#reader-text-toggle').click();
  await expect.poll(async () => Math.abs((await topSentence(page)) - sentence)).toBeLessThanOrEqual(3);

  await page.reload();
  await expect.poll(async () => Math.abs((await topSentence(page)) - sentence)).toBeLessThanOrEqual(3);
  await page.waitForTimeout(2500);
  expect(await pageOf(request, id)).toBe(now);
});

test('Verlassen direkt nach dem Scrollen speichert die Seite', async ({ page, request }) => {
  const { id, url } = await addBook(request, 300);
  await setPage(request, id, 70);
  await page.goto(url);
  await expect.poll(() => topSentence(page)).toBeGreaterThan(400);
  await scrollFrame(page, 1500);
  await page.goto('/app#/dashboard');
  await expect.poll(() => pageOf(request, id)).toBeGreaterThan(70);
});

test('Seitenzahlen der Druckausgabe im EPUB haben Vorrang', async ({ page, request }) => {
  const { id, url } = await addBook(request, 410, { printed: true });
  await setPage(request, id, 70);
  await page.goto(url);
  // Druckseite 70 beginnt mit Satz 345, gleichmäßig verteilt wäre es Satz 337.
  await expect.poll(async () => Math.abs((await topSentence(page)) - 345)).toBeLessThanOrEqual(3);
  await page.waitForTimeout(2500);
  expect(await pageOf(request, id)).toBe(70);
});
