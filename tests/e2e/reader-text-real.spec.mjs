import { test, expect } from 'playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

// Läuft nur gegen das echte Binary (REAL_BINARY=1, PORT zeigt auf den Binary-Port).
// Textansicht zum Markieren (T82): markieren, neu laden, Schrift ändern, Notiz, Liste, Löschen, Zitate.
test.skip(!process.env.REAL_BINARY, 'Nur mit REAL_BINARY=1 gegen das echte Binary');
test.describe.configure({ mode: 'serial' });

const TITLE = 'Markierungstest';
let bookId;
let fileId;

async function ensureBook(request) {
  const list = await (await request.get('/api/books')).json();
  const found = list.find((b) => b.title === TITLE);
  if (found) return found.id;
  const epub = path.join(fileURLToPath(new URL('.', import.meta.url)), 'support', 'make-epub.py');
  const out = path.join(os.tmpdir(), `reader-text-${process.pid}.epub`);
  execFileSync('python3', [epub, out]);
  const res = await request.post('/api/books/upload', {
    multipart: { file: { name: 'markierung.epub', mimeType: 'application/epub+zip', buffer: (await import('node:fs')).readFileSync(out) } },
  });
  expect(res.ok()).toBeTruthy();
  const [item] = await res.json();
  return item.outcome.book.id;
}

async function clearHighlights(request) {
  const rows = await (await request.get(`/api/books/${bookId}/reader-highlights?file_id=${fileId}`)).json();
  for (const r of rows) await request.delete(`/api/quotes/${r.id}`);
}

test.beforeAll(async ({ request }) => {
  bookId = await ensureBook(request);
  const book = await (await request.get(`/api/books/${bookId}`)).json();
  fileId = book.files[0].id;
  await clearHighlights(request);
});

test.afterAll(async ({ request }) => {
  if (bookId && fileId) await clearHighlights(request);
});

async function openText(page) {
  await page.goto(`/app#/read/${bookId}/${fileId}`);
  await page.locator('#reader-text-toggle').click();
  await expect(page.locator('.reader-text')).toBeVisible();
}

/** Selektiert einen eindeutigen Text im Kapitel (echte DOM-Selektion, löst selectionchange aus). */
async function selectText(page, needle) {
  await page.evaluate((n) => {
    const root = document.querySelector('.reader-text');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const i = node.data.indexOf(n);
      if (i >= 0) {
        const r = document.createRange();
        r.setStart(node, i);
        r.setEnd(node, i + n.length);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        return;
      }
    }
    throw new Error(`Text nicht gefunden: ${n}`);
  }, needle);
}

test('Markierung bleibt nach Neuladen und Schriftgröße, Emoji und Umlaute', async ({ page }) => {
  await openText(page);
  await selectText(page, 'Brücke über den Fluss 😀');
  await expect(page.locator('.hl-bar')).toBeVisible();
  await page.locator('.hl-swatch.hl-green').click();
  const mark = page.locator('.reader-text mark.hl-green');
  await expect(mark).toHaveText('Brücke über den Fluss 😀');

  await page.reload();
  await page.locator('#reader-text-toggle').click();
  await expect(page.locator('.reader-text mark.hl-green')).toHaveText('Brücke über den Fluss 😀');

  await page.locator('#reader-settings').click();
  await page.locator('[data-size-step="2"]').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader-text mark.hl-green')).toHaveText('Brücke über den Fluss 😀');
});

test('Tastatur: Auswahl per Taste markieren, Esc schließt die Leiste', async ({ page }) => {
  await openText(page);
  await selectText(page, 'Die Brücke trägt');
  await expect(page.locator('.hl-bar')).toBeVisible();
  await page.keyboard.press('3');
  await expect(page.locator('.reader-text mark.hl-blue')).toHaveText('Die Brücke trägt');

  await selectText(page, 'Zweiter Absatz');
  await expect(page.locator('.hl-bar')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.hl-bar')).toBeHidden();
});

test('Notiz speichern, in der Liste finden und zum Eintrag springen', async ({ page }) => {
  await openText(page);
  await selectText(page, 'Punkt eins');
  await page.locator('.hl-bar').getByRole('button', { name: 'Notiz' }).click();
  await page.locator('.hl-note-input').fill('Wichtig für später');
  await page.locator('.hl-note-input').press('Enter');
  await expect(page.locator('.reader-text mark', { hasText: 'Punkt eins' })).toHaveCount(1);

  await page.locator('#reader-hl-list').click();
  const sheet = page.locator('.hl-sheet');
  await expect(sheet).toBeVisible();
  await sheet.locator('#hl-sheet-q').fill('Wichtig');
  await expect(sheet.locator('.hl-sheet-note')).toHaveText('Wichtig für später');
  await sheet.locator('.hl-sheet-item').click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.reader-text mark', { hasText: 'Punkt eins' })).toHaveCount(1);
});

test('Markierung antippen und löschen; Zitat-Link öffnet die Stelle', async ({ page }) => {
  await openText(page);
  await page.locator('.reader-text mark', { hasText: 'Punkt eins' }).click();
  await expect(page.locator('.hl-bar')).toBeVisible();
  await page.locator('.hl-bar').getByRole('button', { name: 'Löschen' }).click();
  await page.locator('.hl-bar').getByRole('button', { name: 'Wirklich löschen?' }).click();
  await expect(page.locator('.reader-text mark', { hasText: 'Punkt eins' })).toHaveCount(0);

  await page.goto("/app#/quotes");
  const link = page.locator('a', { hasText: 'Im Buch öffnen' }).first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page.locator('.reader-text mark.hl-blue')).toBeVisible();
});

test('Auswahl über mehrere Absätze wird als eine Markierung gespeichert', async ({ page }) => {
  await openText(page);
  // Start und Ende liegen in Textknoten ohne Markierung, damit die Suche von Vortests unabhängig bleibt.
  await page.evaluate(() => {
    const root = document.querySelector('.reader-text');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const find = (needle) => {
      walker.currentNode = root;
      let n;
      while ((n = walker.nextNode())) {
        const i = n.data.indexOf(needle);
        if (i >= 0) return { node: n, i };
      }
      throw new Error(`fehlt: ${needle}`);
    };
    const start = find('war alt.');
    const end = find('Zweiter Absatz');
    const r = document.createRange();
    r.setStart(start.node, start.i);
    r.setEnd(end.node, end.i + 'Zweiter Absatz'.length);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  });
  await expect(page.locator('.hl-bar')).toBeVisible();
  await page.keyboard.press('4');
  const marks = page.locator('.reader-text mark.hl-pink');
  await expect(marks.first()).toBeVisible();
  const joined = (await marks.allInnerTexts()).join(' ');
  expect(joined).toContain('war alt.');
  expect(joined).toContain('Zweiter Absatz');
  await page.reload();
  await page.locator('#reader-text-toggle').click();
  await expect(page.locator('.reader-text mark.hl-pink').first()).toBeVisible();
});
