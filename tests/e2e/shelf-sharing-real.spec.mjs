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

test('Wunschregal, zweites Regal, Einbetten und Empfehlung auf der öffentlichen Seite', async ({ page, browser, request, baseURL }) => {
  await request.put('/api/me/settings', { data: { accept_suggestions: true } });
  const wish = await (await request.post('/api/books', { data: { title: 'Teilbuch Wunsch', authors: ['Kim Beispiel'], page_count: 200, ownership: 'none' } })).json();
  books.push(wish.id);
  const list = (await (await request.get('/api/shelves')).json()).find((s) => s.is_default);
  await request.post('/api/books/bulk', { data: { book_ids: [wish.id], action: 'shelf', shelf_id: list.id } });
  const share = async (what) => (await request.post('/api/shelf-shares', { data: { what } })).json();
  const [wishes, year] = [await share('wunschliste'), await share('jahr/2026')];

  const guest = await browser.newPage();
  const problems = [];
  guest.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await guest.goto(`${baseURL}${wishes.path}`);
  await guest.getByRole('button', { name: 'Geschenk aussuchen' }).click();
  await guest.getByRole('alertdialog').getByRole('button', { name: 'Anzeigen' }).click();
  await guest.getByRole('button', { name: 'Ich schenke das' }).click();
  await expect(guest.getByRole('button', { name: 'Doch nicht schenken' })).toBeVisible();
  await shot(guest, 'wunsch');

  await page.goto('/app#/teilen?was=wunschliste');
  await expect(page.getByText('Ein Wunsch ist als Geschenk reserviert.')).toBeVisible();
  await guest.getByRole('button', { name: 'Doch nicht schenken' }).click();
  await expect(guest.getByRole('button', { name: 'Ich schenke das' })).toBeVisible();

  await page.goto('/app#/teilen?was=jahr%2F2026');
  await page.getByRole('button', { name: 'Zweites Regal dazu' }).click();
  await page.getByLabel('Link zum zweiten Regal').fill(`${baseURL}${wishes.path}`);
  await page.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByText(`zusammen mit ${baseURL}${wishes.path}`)).toBeVisible();
  await page.getByRole('button', { name: 'Einbetten' }).click();
  await expect(page.frameLocator('.embed-frame').locator('.spine')).toHaveCount(3);

  await guest.goto(`${baseURL}${year.path}`);
  await expect(guest.locator('.spine')).toHaveCount(3);
  await guest.getByLabel('Titel des Buchs').fill('Teilbuch Vorschlag');
  await guest.getByLabel('Dein Name').fill('Uli');
  await guest.getByRole('button', { name: 'Empfehlen' }).click();
  await expect(guest.getByText('ist angekommen')).toBeVisible();
  const inbox = await (await request.get('/api/suggestions')).json();
  const mine = (inbox.suggestions ?? inbox).find((s) => s.title === 'Teilbuch Vorschlag');
  expect(mine.suggester_name).toBe('Uli');
  await request.delete(`/api/suggestions/${mine.id}`);
  expect(problems).toEqual([]);
  await guest.close();
});

test('Alle öffentlichen Seiten folgen dem Gerät, auch wenn die App auf Nacht steht', async ({ page, request }) => {
  const book = await (await request.post('/api/books', { data: { title: 'Teilbuch Licht', authors: ['Kim Beispiel'], page_count: 100 } })).json();
  books.push(book.id);
  const link = await (await request.post(`/api/books/${book.id}/share`, { data: {} })).json();
  const shelf = await (await request.post('/api/shelf-shares', { data: { what: 'alle' } })).json();
  await page.addInitScript(() => { localStorage.setItem('mh_theme', 'night'); localStorage.setItem('mh_bunt', '1'); });
  const look = () => page.evaluate(() => [...document.documentElement.classList].filter((c) => ['is-night', 'is-bunt'].includes(c)));
  for (const path of ['/', '/u/local', `/s/${link.token}`, '/s/gibt-es-nicht', shelf.path, `${shelf.path}/einbetten`]) {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(path);
    expect(await look(), path).toEqual([]);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(look, path).toEqual(['is-night']);
  }
  await shot(page, 'dunkel');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/app');
  expect(await look()).toContain('is-night');
});
