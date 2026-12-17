import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

// T71: Cover-, Format-Badge-, Overlay- und Platzhalter-Einstellungen.
// Screenshots nur mit COVER_SHOTS_DIR=<Ordner außerhalb des Repos>.

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const STYLES = ['typografisch', 'bauhaus', 'constructivist', 'memphis', 'clothbound', 'poster', 'aurora', 'vista', 'marbled', 'paperback'];

function book(id, o = {}) {
  return {
    id, title: `Buch ${id}`, subtitle: null, authors: ['Autorin Test'], isbn13: null,
    page_count: 300, published_date: '2024-01-01', language: 'de', series: null, series_index: null,
    has_cover: false, cover_version: 1, genres: [], formats: [], shelf_ids: [],
    status: 'unread', ownership: 'digital', rating: null, current_page: null,
    added_at: '2025-05-15', created_at: '2025-05-15T10:00:00Z', is_private: false,
    wishlist_rank: null, read_count: 0, is_shared: false, is_mine: true,
    ...o,
  };
}

const BOOKS = [
  book('c1', { title: 'Mit Cover und Formaten', has_cover: true, formats: ['epub', 'pdf'], status: 'reading', current_page: 40, rating: 8, series: 'Saga', series_index: 2 }),
  book('c2', { title: 'Mit Cover, Hörbuch', has_cover: true, formats: ['cbz', 'm4b', 'epub'], status: 'read', rating: 6 }),
  book('c3', { title: 'Ohne Cover, mobi', formats: ['mobi'] }),
  book('c4', { title: 'Ohne Datei', formats: [] }),
  book('c5', { title: 'Bildfehler', has_cover: true, formats: ['pdf'] }),
  book('c6', { title: 'Gelesen ohne Cover', formats: ['azw3'], status: 'read' }),
];

async function openCatalog(page, books = BOOKS) {
  await page.route('**/api/books', (route) => route.fulfill({ json: books }));
  await page.route('**/api/books/*/cover**', (route) => {
    if (route.request().url().includes('/c5/')) return route.fulfill({ status: 404, body: 'nicht gefunden' });
    return route.fulfill({ contentType: 'image/png', body: PNG_1X1 });
  });
  await page.goto('/app#/');
  await expect(page.locator('#overview-book-grid .book-card, .shelf-row .book-card').first()).toBeVisible();
}

async function mountSettings(page) {
  await page.evaluate(async () => {
    const mod = await import('/js/cover-settings.js');
    const host = document.createElement('section');
    host.id = 'cover-test-host';
    document.querySelector('#main').prepend(host);
    mod.mountCoverSettings(host);
    // Erweiterte Optionen sind eingeklappt; der Test braucht sie.
    host.querySelectorAll('details').forEach((d) => { d.open = true; });
  });
  await expect(page.locator('[data-cover-settings] .cs-heading')).toHaveText('Cover und Formate');
}

// Markup-Änderungen (Format-Variante, Platzhalter) zeichnet die App bei offener Einstellungsseite nicht sofort neu.
// Wie in der App kommt der Katalog bei der Rückkehr zur Übersicht frisch.
async function refreshCatalog(page) {
  // Derselbe Router wie beim Zurückkehren zur Übersicht, ohne asynchrone Nebenrouten.
  await page.evaluate(() => window.dispatchEvent(new Event('hashchange')));
  await expect(page.locator('#overview-content')).toHaveCount(1);
  await expect(page.locator('.book-card').first()).toBeVisible();
}

// Schaltet ein Eingabefeld per Klick auf das Element (gleiche change-Events wie ein Nutzerklick,
// ohne dass der sticky Header auf Mobil den Klick abfängt).
const clickInput = (loc) => loc.evaluate((el) => el.click());

const prefsStored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('bib_cover_prefs') || 'null'));

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  // Einmal pro Tab leeren, damit ein Neuladen die gespeicherten Einstellungen prüft.
  await page.addInitScript(() => {
    try {
      if (!sessionStorage.getItem('cover-test-init')) {
        localStorage.clear();
        sessionStorage.setItem('cover-test-init', '1');
      }
    } catch { /* ignore */ }
  });
  await mockApi(page, { unknown: [] });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test('Formate, Overlays und Schalter wirken per Attribut und werden gespeichert (T71)', async ({ page }) => {
  await openCatalog(page);
  const card = (id) => page.locator(`.book-card[data-card-id="${id}"]`).first();
  // Standard: Formate als Chip, echte Cover bleiben, Typografie für Bücher ohne Cover.
  await expect(card('c1').locator('.cover-fmt')).toHaveAttribute('data-label', 'EPUB');
  await expect(card('c3').locator('.cover-fmt')).toHaveAttribute('data-label', 'MOBI');
  await expect(card('c4').locator('.cover-fmt')).toHaveCount(0);
  await expect(card('c1').locator('img.book-cover-img')).toHaveCount(1);
  await expect(card('c3').locator('.cover-fallback')).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('data-cover-badges', 'on');

  await mountSettings(page);

  // Format-Badges aus: nur CSS-Attribut, kein Neu-Rendern.
  await clickInput(page.getByLabel('Format-Badges anzeigen'));
  await expect(page.locator('html')).toHaveAttribute('data-cover-badges', 'off');
  await expect(card('c1').locator('.cover-fmt')).toBeHidden();
  await clickInput(page.getByLabel('Format-Badges anzeigen'));
  await expect(card('c1').locator('.cover-fmt')).toBeVisible();

  // Mehrere Formate: Zähler-Blase rendert die Variante neu und zeigt die Anzahl.
  await clickInput(page.locator('input[name="cs-mode"][value="bubble"]'));
  await refreshCatalog(page);
  await expect(card('c2').locator('.cover-fmt--bubble')).toHaveAttribute('data-count', '3');
  await expect(card('c1').locator('.cover-fmt--primary')).toHaveCount(0);

  // Overlay Lesestatus aus: Status-Badges verschwinden per CSS.
  await expect(card('c2').locator('.cover-badge-stack .badge--read')).toBeVisible();
  await clickInput(page.locator('input[data-cs="overlay"][value="status"]'));
  await expect(card('c2').locator('.cover-badge-stack .badge--read')).toBeHidden();
  await expect(card('c1').locator('.cover-badge-stack .badge--reading')).toBeHidden();

  // Overlay Bewertung: Meta-Element mit Sternen erscheint.
  await clickInput(page.locator('input[data-cs="overlay"][value="rating"]'));
  await expect(page.locator('html')).toHaveAttribute('data-cover-ov', /rating/);
  await expect(card('c1').locator('.cover-meta')).toHaveAttribute('data-rating', '★ 4,0');

  // Platzhalter-Stil Bauhaus: Bücher ohne Cover bekommen SVG, echte Cover bleiben.
  await clickInput(page.locator('input[name="cs-ph"][value="bauhaus"]'));
  await refreshCatalog(page);
  await expect(card('c3').locator('.cover-ph--bauhaus svg')).toHaveCount(1);
  await expect(card('c1').locator('img.book-cover-img')).toHaveCount(1);
  await expect(card('c4').locator('.cover-ph--bauhaus')).toHaveCount(1);

  // Bildfehler (c5) fällt auf den gewählten Platzhalter zurück (lazy-Bilder laden erst im Sichtbereich).
  await card('c5').scrollIntoViewIfNeeded();
  await expect(card('c5').locator('.cover-ph--bauhaus')).toHaveCount(1, { timeout: 5000 });

  // Platzhalter für alle: keine Cover-Bilder mehr, echte Cover bleiben gespeichert.
  await clickInput(page.getByLabel('Platzhalter für alle Bücher anzeigen'));
  await refreshCatalog(page);
  await expect(page.locator('img.book-cover-img')).toHaveCount(0);
  await expect(card('c1').locator('.cover-ph--bauhaus')).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('data-cover-ph-all', 'on');
  await clickInput(page.getByLabel('Platzhalter für alle Bücher anzeigen'));
  await refreshCatalog(page);
  await expect(card('c1').locator('img.book-cover-img')).toHaveCount(1);

  // Gespeichert und nach dem Neuladen vor dem ersten Paint angewendet.
  const stored = await prefsStored(page);
  expect(stored).toMatchObject({ showFormatBadges: true, formatMode: 'bubble', placeholderStyle: 'bauhaus', placeholdersForAll: false });
  expect(stored.overlays).not.toContain('status');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-cover-ov', /rating/);
  await expect(page.locator('html')).toHaveAttribute('data-cover-badges', 'on');

  // Zurücksetzen stellt die Standardwerte wieder her.
  await mountSettings(page);
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect(page.locator('input[name="cs-ph"][value="typografisch"]')).toBeChecked();
  await refreshCatalog(page);
  await expect(page.locator('.book-card .cover-ph')).toHaveCount(0);
  expect(await prefsStored(page)).toMatchObject({ placeholderStyle: 'typografisch', formatMode: 'primary' });
});

test('Ungültige gespeicherte Werte fallen auf Standards zurück', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('bib_cover_prefs', JSON.stringify({ placeholderStyle: 'nicht-da', formatMode: 'x', overlays: ['progress', 'quatsch'] }));
  });
  await openCatalog(page);
  await expect(page.locator('html')).toHaveAttribute('data-cover-ov', 'progress');
  await expect(page.locator('.cover-ph')).toHaveCount(0);
  await expect(page.locator('.cover-fmt--primary').first()).toBeAttached();
});

// Sichtprüfung: alle Platzhalter-Stile (Tag und Nacht) und alle Format-Varianten, nur mit COVER_SHOTS_DIR.
test('Platzhalter-Stile und Format-Varianten als Screenshots', async ({ page }, testInfo) => {
  test.skip(!process.env.COVER_SHOTS_DIR, 'COVER_SHOTS_DIR nicht gesetzt');
  test.skip(testInfo.project.name !== 'desktop', 'nur Desktop');
  test.setTimeout(300_000);
  const dir = path.resolve(process.env.COVER_SHOTS_DIR);
  mkdirSync(dir, { recursive: true });
  const ALL_OVERLAYS = ['progress', 'format', 'rating', 'status', 'series'];
  const shots = [
    ...STYLES.flatMap((style) => ['day', 'night'].map((mode) => ({ name: `${style}-${mode}`, style, mode, formatMode: 'primary' }))),
    ...['bubble', 'underline', 'pips', 'seal', 'dots', 'kinds'].map((formatMode) => ({ name: `format-${formatMode}-day`, style: 'bauhaus', mode: 'day', formatMode })),
  ];
  for (const shot of shots) {
    await openCatalog(page);
    await page.evaluate(({ style, formatMode, overlays }) => {
      localStorage.setItem('bib_cover_prefs', JSON.stringify({ placeholderStyle: style, formatMode, overlays }));
    }, { style: shot.style, formatMode: shot.formatMode, overlays: ALL_OVERLAYS });
    await page.reload();
    await expect(page.locator('.book-card').first()).toBeVisible();
    await page.locator(shot.mode === 'night' ? '#btn-night' : '#btn-day').click();
    const gridBtn = page.locator('[data-view="grid"]');
    if (!(await gridBtn.isVisible())) await page.locator('#btn-mobile-filters').click();
    await gridBtn.click();
    const grid = page.locator('#overview-book-grid');
    await expect(grid.locator('.book-card').first()).toBeVisible();
    await grid.screenshot({ path: path.join(dir, `${shot.name}.png`) });
  }
});
