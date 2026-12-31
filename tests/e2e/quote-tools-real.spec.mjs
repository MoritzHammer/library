import { test, expect } from 'playwright/test';

// Läuft nur gegen das echte Binary: Kategorien verwalten und Zitat öffentlich teilen.
test.skip(!process.env.REAL_BINARY, 'Nur mit REAL_BINARY=1 gegen das echte Binary');
test.describe.configure({ mode: 'serial' });

// Bilder zum Anschauen: SHOTS=1
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `/tmp/shot-${name}.png`, fullPage: true }) : null);

let book;
let quote;

test.beforeAll(async ({ request }) => {
  await request.put('/api/me/onboarding', { data: { onboarding_done: true, tour_done: true } });
  const res = await request.post('/api/books', { data: { title: 'Zitatbuch', authors: ['Kim Beispiel'] } });
  expect(res.ok()).toBeTruthy();
  book = await res.json();
  quote = await (await request.post(`/api/books/${book.id}/quotes`, {
    data: { quote_text: 'Ein Satz zum Teilen.', note: 'Geheime Notiz', page_ref: 'S. 7', is_favorite: true },
  })).json();
});

test.afterAll(async ({ request }) => {
  for (const c of await (await request.get('/api/quotes/categories')).json()) await request.delete(`/api/quotes/categories/${c.id}`);
  if (book) await request.delete(`/api/books/${book.id}`);
});

const card = (page) => page.locator('.quote-card', { hasText: 'Ein Satz zum Teilen.' });

test('mehrere Kategorien an einem Zitat, filtern', async ({ page }) => {
  await page.goto('/app#/quotes');
  await card(page).locator('[data-edit-quote]').click();
  const picker = page.locator('#qe-categories');
  await picker.getByRole('button', { name: 'Humor' }).click();
  await page.locator('#qe-category').fill('Trost, Mut');
  await page.locator('#quote-edit-form [type="submit"]').click();
  await expect(card(page).locator('[data-qcat]')).toHaveText(['Humor', 'Mut', 'Trost']);
  await page.locator('#btn-quotes-filter').click();
  await page.locator('.quotes-filter-row [data-qcat="Mut"]').click();
  await expect(page.locator('.quote-card')).toHaveCount(1);
  await page.locator('.quotes-filter-row [data-qcat=""]').click();
});

test('Kategorien umbenennen, zusammenlegen, löschen und anlegen', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  await page.goto('/app#/quotes');
  await shot(page, 'zitate');
  await page.locator('#btn-quotes-filter').click();
  await page.locator('#btn-manage-cats').click();
  const field = (name) => page.getByLabel(`Name von ${name}`, { exact: true });
  await shot(page, 'kategorien');
  await field('Mut').fill('Zuversicht');
  await field('Mut').press('Enter');
  await expect(field('Zuversicht')).toBeVisible();
  await field('Humor').fill('trost');
  await field('Humor').press('Enter');
  await page.locator('.confirm-ok').click();
  await expect(field('Humor')).toHaveCount(0);
  await page.locator('#cat-add-input').fill('Liebe, Tod');
  await page.locator('#cat-add-form [type="submit"]').click();
  await expect(field('Tod')).toBeVisible();
  await page.locator('li', { has: field('Zuversicht') }).locator('[data-cat-del]').click();
  await page.locator('.confirm-ok').click();
  await expect(field('Zuversicht')).toHaveCount(0);
  await page.locator('#modal-close').click();
  await expect(card(page).locator('[data-qcat]')).toHaveText(['Trost']);
});

test('Zitat öffentlich teilen, Buchseite öffnen, widerrufen', async ({ page, browser }) => {
  page.on('dialog', (d) => d.accept());
  await page.goto('/app#/quotes');
  await card(page).locator('[data-public-quote]').click();
  const url = await page.locator('.share-qr-url').textContent();
  expect(url).toContain('/s/q/');
  await expect.poll(() => page.locator('.share-qr-img').evaluate((i) => i.naturalWidth)).toBeGreaterThan(0);

  const guest = await (await browser.newContext()).newPage();
  await guest.goto(url);
  await expect(guest.locator('blockquote')).toContainText('Ein Satz zum Teilen.');
  await expect(guest.locator('body')).not.toContainText('Geheime Notiz');
  await shot(guest, 'zitat');
  await guest.getByRole('link', { name: 'Zum Buch' }).click();
  await expect(guest.locator('.share-title')).toHaveText('Zitatbuch');
  await guest.getByRole('link', { name: 'Zum Zitat' }).click();
  await expect(guest.locator('blockquote')).toBeVisible();

  await page.locator('#btn-share-revoke').click();
  await page.locator('.confirm-ok').click();
  await expect(card(page).locator('[data-public-quote]')).toHaveText('Öffentlich teilen');
  expect((await guest.goto(url)).status()).toBe(404);
});

test('Buchseite: Zitat mit Kategorien anlegen und teilen', async ({ page }) => {
  await page.goto(`/app#/book/${book.id}`);
  await page.locator('#book-tab-zitate').click();
  await page.locator('#detail-quote-add summary').click();
  await page.locator('#dq-text').fill('Zweiter Satz.');
  await page.locator('#dq-categories').getByRole('button', { name: 'Liebe' }).click();
  await page.locator('#dq-category').fill('Neu');
  await page.locator('#detail-quote-form [type="submit"]').click();
  const c = page.locator('.quote-card', { hasText: 'Zweiter Satz.' });
  await expect(c.locator('.quote-cat-chip')).toHaveText(['Liebe', 'Neu']);
  await c.locator('[data-public-quote]').click();
  await expect(page.locator('.share-qr-url')).toContainText('/s/q/');
  await page.locator('#modal-close').click();
  await expect(c.locator('[data-public-quote]')).toHaveText('Öffentlich geteilt');
});
