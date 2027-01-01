import { test, expect } from 'playwright/test';

// Läuft nur gegen das echte Binary: Regal auswählen, teilen, ohne Anmeldung ansehen, zurückziehen.
test.skip(!process.env.REAL_BINARY, 'Nur mit REAL_BINARY=1 gegen das echte Binary');
test.describe.configure({ mode: 'serial' });

// Bilder zum Anschauen: SHOTS=1
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `/tmp/shot-${name}.png`, fullPage: true }) : null);

const books = [];
let shelf;

test.beforeAll(async ({ request }) => {
  await request.put('/api/me/onboarding', { data: { onboarding_done: true, tour_done: true } });
  for (const [title, day, rating, priv] of [['Teilbuch eins', '2026-02-01', 10], ['Teilbuch zwei', '2026-05-01', 7], ['Teilbuch geheim', '2026-06-01', 10, true]]) {
    const book = await (await request.post('/api/books', { data: { title, authors: ['Kim Beispiel'], page_count: 320 } })).json();
    const res = await request.put(`/api/books/${book.id}/reading`, { data: { status: 'read', finished_at: day, rating, is_private: Boolean(priv), notes: 'Geheime Notiz' } });
    expect(res.ok()).toBeTruthy();
    books.push(book.id);
  }
  shelf = await (await request.post('/api/shelves', { data: { name: 'Urlaubsregal' } })).json();
  await request.post('/api/books/bulk', { data: { book_ids: books.slice(0, 1), action: 'shelf', shelf_id: shelf.id } });
});

test.afterAll(async ({ request }) => {
  for (const link of await (await request.get('/api/shelf-shares')).json()) await request.delete(`/api/shelf-shares/${link.id}`);
  for (const id of books) await request.delete(`/api/books/${id}`);
  if (shelf) await request.delete(`/api/shelves/${shelf.id}`);
});

test('Lesejahr vom Tagebuch aus teilen, öffentlich ansehen, zurückziehen', async ({ page, browser, baseURL, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/app#/tagebuch');
  await page.getByRole('link', { name: 'Regale teilen' }).click();
  const main = page.locator('#main');
  await expect(main.getByRole('link', { name: /Urlaubsregal.*1 Buch/ })).toBeVisible();
  await shot(page, 'auswahl');
  await main.getByRole('link', { name: /Gelesen 2026.*2 Bücher/ }).click();
  await expect(main.getByRole('option')).toHaveCount(2);
  await main.getByRole('button', { name: 'Als Poster' }).click();
  const poster = page.getByRole('dialog', { name: 'Als Poster' });
  await poster.getByLabel('Format').selectOption('a4');
  const sheet = poster.getByRole('img', { name: 'Vorschau des Posters' });
  await expect.poll(() => sheet.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  const [file] = await Promise.all([page.waitForEvent('download'), poster.getByRole('button', { name: 'Poster sichern' }).click()]);
  expect(file.suggestedFilename()).toBe('poster-gelesen-2026.pdf');
  await poster.getByRole('button', { name: 'Dialog schließen' }).click();

  await main.getByRole('button', { name: 'Öffentlich teilen' }).click();
  await expect(main.getByRole('button', { name: 'Link verschicken' })).toBeVisible();
  const url = await page.evaluate(() => navigator.clipboard.readText());
  expect(url).toMatch(new RegExp(`^${baseURL}/s/r/[\\w-]{22}$`));
  await shot(page, 'geteilt');

  const guest = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const problems = [];
  guest.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await guest.goto(url);
  await expect(guest).toHaveTitle(/^Gelesen 2026 · /);
  await expect(guest.getByRole('option')).toHaveCount(2);
  await guest.getByRole('option', { name: /Teilbuch zwei/ }).click();
  await expect(guest.locator('.shelf-pick')).toContainText('Kim Beispiel');
  await expect(guest.locator('.shelf-pick')).toContainText('320 Seiten');
  await expect(guest.locator('body')).not.toContainText('geheim');
  await shot(guest, 'oeffentlich');
  expect(problems).toEqual([]);

  await main.getByRole('button', { name: 'QR-Code und Ablauf' }).click();
  const qr = page.getByRole('img', { name: 'QR-Code zum Regal Gelesen 2026' });
  await expect.poll(() => qr.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  await page.getByLabel('Gültigkeit ändern').selectOption('7');
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.locator('#share-expiry-status')).toContainText('Gültig bis');
  await shot(page, 'qr');
  await page.getByRole('button', { name: 'Freigabe widerrufen' }).click();
  await page.locator('.confirm-backdrop').getByRole('button', { name: 'Freigabe widerrufen' }).click();
  await expect(main.getByRole('button', { name: 'Öffentlich teilen' })).toBeVisible();
  const gone = await guest.goto(url);
  expect(gone.status()).toBe(404);
  await guest.close();
});

test('eigenes Regal: Dialog führt zur Auswahl, geteilt steht es oben, gelöscht endet der Link', async ({ page, request }) => {
  const link = await (await request.post('/api/shelf-shares', { data: { what: `regal/${shelf.id}` } })).json();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app#/mehr');
  await page.locator('[data-more-action="shelves"]').click();
  await page.getByRole('link', { name: 'Regale als öffentliche Seite teilen' }).click();
  await expect(page.getByRole('heading', { name: 'Öffentlich' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#main').getByRole('link', { name: 'Mehr' })).toBeVisible();
  await shot(page, 'auswahl-handy');
  await page.getByRole('link', { name: /Urlaubsregal.*Geteilt/ }).first().click();
  await expect(page.getByRole('button', { name: 'Nicht mehr teilen' })).toBeVisible();
  expect((await request.get(link.path)).status()).toBe(200);
  await request.delete(`/api/shelves/${shelf.id}`);
  expect((await request.get(link.path)).status()).toBe(404);
  shelf = null;
});
