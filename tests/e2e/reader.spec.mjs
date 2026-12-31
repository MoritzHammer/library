import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { appBooks } from './fixtures.mjs';

// Reader-Fortschritt (T07). Kapitelabruf ist rein lesend; gespeichert wird nur
// per PUT, Erfolg erst nach Bestätigung, offline wird dauerhaft vorgemerkt.

const BOOK = appBooks[0].id;
const FILE = 'f1';
const TOTAL = 3;
const PENDING_KEY = 'mh_reader_pending_v1';

// Der Mock verhält sich wie der Server: getBook liefert den zuletzt bestätigten Stand.
async function mockReader(page, { onPut, currentChapter = 0, book = {}, chars = null } = {}) {
  const puts = [];
  let serverChapter = currentChapter;
  await page.route(`**/api/books/${BOOK}`, (route) => route.fulfill({
    json: { ...appBooks[0], ...book, current_chapter: serverChapter, files: [{ id: FILE, format: 'epub' }] },
  }));
  await page.route(`**/api/books/${BOOK}/files/${FILE}/toc`, (route) => route.fulfill({
    json: { total_chapters: TOTAL, chapters: Array.from({ length: TOTAL }, (_, i) => ({ index: i, title: `Kapitel ${i + 1}`, ...(chars && { chars: chars[i] }) })) },
  }));
  await page.route(new RegExp(`/api/books/${BOOK}/files/${FILE}/chapter/(\\d+)$`), (route) => {
    const idx = Number(route.request().url().match(/chapter\/(\d+)$/)[1]);
    return route.fulfill({ json: { index: idx, total_chapters: TOTAL, html: `<h1>Inhalt Kapitel ${idx + 1}</h1>` } });
  });
  await page.route(`**/api/books/${BOOK}/reader-progress`, async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    puts.push(body);
    const res = onPut ? onPut(body) : { status: 200 };
    if (res === 'abort') return route.abort('internetdisconnected');
    if (res.status === 200) {
      serverChapter = body.chapter;
      return route.fulfill({ json: { saved: true, progress: { current_chapter: body.chapter, updated_at: new Date().toISOString() } } });
    }
    return route.fulfill({ status: res.status, json: res.json });
  });
  return puts;
}

const pendingIn = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}'), PENDING_KEY);

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Fortschritt wird explizit gespeichert und erst nach Bestätigung angezeigt', async ({ page }) => {
  const puts = await mockReader(page);
  await page.goto(`/app#/read/${BOOK}/${FILE}`);
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 1');
  await expect(page.locator('#reader-sync')).toHaveText('Lesestand gespeichert');
  expect(puts[0]).toMatchObject({ chapter: 0, total_chapters: TOTAL, force: false });
  expect(typeof puts[0].client_updated_at).toBe('string');

  await page.locator('#reader-next').click();
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 2');
  await expect.poll(() => puts.length).toBe(2);
  expect(puts[1].chapter).toBe(1);
  expect(await pendingIn(page)).toEqual({});
});

test('Schreibfehler zeigt keinen Erfolg und behält den Stand', async ({ page }) => {
  await mockReader(page, { onPut: () => ({ status: 500, json: { message: 'DB gesperrt' } }) });
  await page.goto(`/app#/read/${BOOK}/${FILE}`);
  // Kapitel kommt (z. B. aus dem Cache), Speichern scheitert.
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 1');
  await expect(page.locator('#reader-sync')).toContainText('noch nicht gespeichert');
  await expect(page.locator('#reader-sync')).not.toHaveText('Lesestand gespeichert');
  const pending = await pendingIn(page);
  expect(pending[BOOK]).toMatchObject({ chapter: 0, fileId: FILE });
});

test('Offline gelesen, Browser neu gestartet, beim Wiederverbinden übertragen', async ({ page }) => {
  let online = false;
  const puts = await mockReader(page, {
    onPut: () => (online ? { status: 200 } : 'abort'),
  });
  await page.goto(`/app#/read/${BOOK}/${FILE}`);
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 1');
  await page.locator('#reader-next').click();
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 2');
  await expect(page.locator('#reader-sync')).not.toHaveText('Lesestand gespeichert');
  const before = await pendingIn(page);
  expect(before[BOOK].chapter).toBe(1);
  const stamp = before[BOOK].clientUpdatedAt;

  // "Browserneustart" weiterhin offline: Vormerkung bleibt, Reader setzt lokal fort.
  await page.reload();
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 2');
  expect((await pendingIn(page))[BOOK]).toMatchObject({ chapter: 1, clientUpdatedAt: stamp });

  // Wiederverbinden: online-Ereignis überträgt den ursprünglichen Stand mit Zeitstempel.
  online = true;
  const putsBefore = puts.length;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => puts.length).toBeGreaterThan(putsBefore);
  const flushed = puts.slice(putsBefore).find((p) => p.client_updated_at === stamp);
  expect(flushed).toMatchObject({ chapter: 1 });
  await expect(page.locator('#reader-sync')).toHaveText('Lesestand gespeichert');
  await expect.poll(async () => Object.keys(await pendingIn(page)).length).toBe(0);
});

test('Neuerer Stand eines anderen Geräts wird nicht still überschrieben', async ({ page }) => {
  const puts = await mockReader(page, {
    onPut: (body) => (body.force
      ? { status: 200 }
      : { status: 409, json: { saved: false, conflict: true, message: 'Neuerer Lesestand', server: { current_chapter: 2, updated_at: '2030-01-01T10:00:00Z' } } }),
  });
  await page.goto(`/app#/read/${BOOK}/${FILE}`);
  const conflict = page.locator('#reader-conflict');
  await expect(conflict).toBeVisible();
  await expect(conflict).toContainText('Kapitel 3');
  await expect(page.locator('#reader-sync')).not.toHaveText('Lesestand gespeichert');
  expect((await pendingIn(page))[BOOK].conflict).toMatchObject({ current_chapter: 2 });

  await page.locator('#reader-keep-local').click();
  await expect(page.locator('#reader-sync')).toHaveText('Lesestand gespeichert');
  expect(puts.at(-1)).toMatchObject({ chapter: 0, force: true });
  expect(await pendingIn(page)).toEqual({});
});

test('Konflikt: zum Stand des anderen Geräts springen', async ({ page }) => {
  await mockReader(page, {
    onPut: () => ({ status: 409, json: { saved: false, conflict: true, message: 'Neuerer Lesestand', server: { current_chapter: 2, updated_at: '2030-01-01T10:00:00Z' } } }),
  });
  await page.goto(`/app#/read/${BOOK}/${FILE}`);
  await page.locator('#reader-use-server').click();
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 3');
  await expect(page.locator('#reader-conflict')).toBeHidden();
  expect(await pendingIn(page)).toEqual({});
});

test('alle Knöpfe der Reader-Leiste liegen im Bild, Schrift lässt sich öffnen', async ({ page }) => {
  await mockReader(page);
  await page.goto(`/app#/read/${BOOK}/${FILE}`);
  await expect(page.locator('#reader-content')).toBeVisible();
  const width = page.viewportSize().width;
  for (const btn of await page.locator('.reader-bar button').all()) {
    const box = await btn.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }
  await page.locator('#reader-settings').click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('von Hand gesetzte Seite bestimmt das Kapitel und wird nicht überschrieben', async ({ page }) => {
  // Seite 70 von 300 liegt bei diesen Textlängen im zweiten Kapitel, gespeichert ist noch das erste.
  const puts = await mockReader(page, { book: { status: 'reading', page_count: 300, current_page: 70 }, chars: [1000, 8000, 1000] });
  await page.goto(`/app#/read/${BOOK}/${FILE}`);
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 2');
  await expect(page.locator('#reader-pos')).toHaveText('Kapitel 2 / 3, Seite 70 / 300');
  await expect(page.locator('#reader-sync')).toHaveText('Lesestand gespeichert');
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ chapter: 1, page: 70 });
});

test('Sprung zu einem Zitat lässt den Lesestand stehen', async ({ page }) => {
  const puts = await mockReader(page, { book: { status: 'reading', page_count: 300, current_page: 70 }, chars: [1000, 8000, 1000] });
  await page.goto(`/app#/read/${BOOK}/${FILE}?ch=2`);
  await expect(page.frameLocator('#reader-content').locator('body')).toContainText('Inhalt Kapitel 3');
  await page.waitForTimeout(1500);
  expect(puts).toHaveLength(0);
});

test('Handy: Beim Lesen treten die Leisten zurück, ein Tipp auf die Zeile unten holt sie wieder', async ({ page, isMobile }) => {
  await mockReader(page);
  await page.route(new RegExp(`/api/books/${BOOK}/files/${FILE}/chapter/(\\d+)$`), (route) => route.fulfill({
    json: { index: 0, total_chapters: TOTAL, html: `<h1>Langes Kapitel</h1>${'<p>Ein Absatz zum Weiterlesen.</p>'.repeat(200)}` },
  }));
  await page.goto(`/app#/read/${BOOK}/${FILE}`);
  const frame = page.locator('#reader-content');
  await expect(page.frameLocator('#reader-content').locator('h1')).toBeVisible();
  const scrollBy = (y) => frame.evaluate((el, dy) => el.contentWindow.scrollBy(0, dy), y);
  const bar = page.locator('.reader-bar');
  const show = page.locator('#reader-show');
  await expect(show).toBeHidden();
  const before = (await frame.boundingBox()).height;

  await page.waitForTimeout(700);
  await scrollBy(600);
  if (!isMobile) {
    await page.waitForTimeout(700);
    await expect(bar).toBeVisible();
    return;
  }
  await expect(bar).toBeHidden();
  await expect(page.locator('#reader-next')).toBeHidden();
  await expect(show).toContainText('Kapitel 1 / 3');
  expect((await frame.boundingBox()).height).toBeGreaterThan(before + 80);

  await show.click();
  await expect(bar).toBeVisible();
  await expect(show).toBeHidden();
  await page.waitForTimeout(700);
  await expect(bar).toBeVisible();

  // Zurückscrollen und das Ende des Kapitels zeigen die Leisten ebenfalls.
  await scrollBy(600);
  await expect(bar).toBeHidden();
  await scrollBy(-200);
  await expect(bar).toBeVisible();
  await scrollBy(400);
  await expect(bar).toBeHidden();
  await scrollBy(99999);
  await expect(page.locator('#reader-next')).toBeVisible();
});
