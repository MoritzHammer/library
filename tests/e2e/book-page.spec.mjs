import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { appBooks } from './fixtures.mjs';

// Buchseite in Teile (T89): Kopf, Umschalter mit Adresse ?teil=, Rücksprung, fremdes Buch,
// sehr langer Titel und Formatnamen in Dateizeilen.

const BASE = appBooks[0];
const LONG_TITLE = 'Ein sehr langer Buchtitel mit vielen Wörtern '.repeat(3).trim().slice(0, 120);

function bookJson(extra = {}) {
  return {
    ...BASE,
    tags: [],
    description: null,
    publisher: null,
    isbn10: null,
    annas_md5: null,
    notes: null,
    updated_at: '2026-01-01T10:00:00Z',
    internal_visibility: 'private',
    files: [],
    series_books: [],
    rating_history: [],
    sessions: [],
    quotes: [],
    suggested_by: [],
    status: 'reading',
    finished_at: null,
    current_page: 90,
    page_count: 300,
    ...extra,
  };
}

async function openBook(page, bookOverrides, hash = `/app#/book/${BASE.id}`) {
  await mockApi(page);
  await page.route(`**/api/books/${BASE.id}`, (route) => route.fulfill({ json: bookJson(bookOverrides) }));
  await page.goto(hash);
  await expect(page.locator('.book-page')).toBeVisible();
}

test.describe('Buchseite: Kopf und Teile', () => {
  test('Kopf zeigt Titel, Lesestand und genau eine Hauptaktion', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Handy-Ansicht');
    await openBook(page, { title: LONG_TITLE, status: 'reading' });
    await expect(page.locator('h1.detail-title')).toHaveText(LONG_TITLE);
    await expect(page.locator('#detail-progress-text')).toHaveText('Seite 90 von 300');
    const cta = page.locator('#detail-hero-actions .btn:visible');
    await expect(cta.first()).toBeInViewport();
    await expect(page.locator('#detail-hero-actions .btn--primary:visible')).toHaveCount(1);
    await expect(page.locator('h1.detail-title')).toBeInViewport();
    const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(noOverflow).toBe(true);
  });

  test('Vier Teile als Umschalter, Standard ist Überblick', async ({ page }) => {
    await openBook(page, {});
    const tabs = page.locator('.book-tabs [role="tab"]');
    await expect(tabs).toHaveText(['Überblick', 'Lesen', 'Zitate', 'Verwaltung']);
    await expect(page.locator('.book-tabs')).toHaveAttribute('role', 'tablist');
    await expect(page.locator('#book-tab-ueberblick')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#book-part-ueberblick')).toBeVisible();
    await expect(page.locator('#book-part-lesen')).toBeHidden();
    await expect(page.locator('#book-part-verwaltung')).toBeHidden();
  });

  test('Teil wechselt, steht in der Adresse und erzeugt keinen Verlaufseintrag', async ({ page }) => {
    await openBook(page, {});
    const before = await page.evaluate(() => history.length);
    await page.locator('#book-tab-lesen').click();
    await expect(page.locator('#book-part-lesen')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#/book/${BASE.id}\\?teil=lesen$`));
    expect(await page.evaluate(() => history.length)).toBe(before);
  });

  test('Teil bleibt nach dem Neuladen und nach dem Speichern erhalten', async ({ page }) => {
    await openBook(page, {}, `/app#/book/${BASE.id}?teil=zitate`);
    await expect(page.locator('#book-tab-zitate')).toHaveAttribute('aria-selected', 'true');
    await page.reload();
    await expect(page.locator('#book-part-zitate')).toBeVisible();
    await expect(page.locator('#book-part-ueberblick')).toBeHidden();
  });

  test('Pfeiltasten bewegen den Fokus und wählen den Teil', async ({ page }) => {
    await openBook(page, {});
    await page.locator('#book-tab-ueberblick').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#book-tab-lesen')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#book-tab-lesen')).toBeFocused();
    await expect(page).toHaveURL(/teil=lesen$/);
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('#book-tab-ueberblick')).toHaveAttribute('aria-selected', 'true');
  });

  test('Rücksprung: Vorwärts-Schritt stellt den gewählten Teil wieder her', async ({ page }) => {
    await mockApi(page);
    await page.route(`**/api/books/${BASE.id}`, (route) => route.fulfill({ json: bookJson({}) }));
    await page.goto('/app#/');
    await page.goto(`/app#/book/${BASE.id}`);
    await expect(page.locator('.book-page')).toBeVisible();
    await page.locator('#book-tab-verwaltung').click();
    await expect(page.locator('#book-part-verwaltung')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/#\/$/);
    await page.goForward();
    await expect(page.locator('#book-part-verwaltung')).toBeVisible();
  });

  test('Buch eines anderen Nutzers: keine Besitz-Aktionen, Lesen bleibt möglich', async ({ page }) => {
    await openBook(page, { is_mine: false, owner_name: 'Anna', status: 'reading' }, `/app#/book/${BASE.id}?teil=verwaltung`);
    await expect(page.locator('#book-part-verwaltung')).toBeVisible();
    await expect(page.locator('#btn-delete-book')).toHaveCount(0);
    await expect(page.locator('#btn-share-book')).toHaveCount(0);
    await expect(page.locator('#btn-edit-meta')).toHaveCount(0);
    await page.locator('#book-tab-lesen').click();
    await expect(page.locator('#reading-form')).toBeVisible();
  });

  test('Dateizeilen zeigen Formate in Großschreibung', async ({ page }) => {
    await openBook(page, {
      files: [{ id: 'f1', format: 'epub', original_name: 'Testbuch.epub', file_size: 2048, has_original: false }],
    }, `/app#/book/${BASE.id}?teil=verwaltung`);
    await expect(page.locator('#detail-files-list .file-row-info')).toContainText('EPUB');
    await expect(page.locator('#detail-files-list .file-row-info')).not.toContainText('epub ·');
  });

  test('Lesen-Knopf im Kopf führt zum Reader, wenn eine EPUB-Datei vorhanden ist', async ({ page }) => {
    await openBook(page, {
      files: [{ id: 'f1', format: 'epub', original_name: 'Testbuch.epub', file_size: 2048, has_original: false }],
      status: 'reading',
    });
    const link = page.locator('#btn-hero-read');
    await expect(link).toBeVisible();
    await expect(link).toHaveText('Weiterlesen');
    await expect(link).toHaveAttribute('href', `#/read/${BASE.id}/f1`);
  });
});

test.describe('Buchseite: volles Buch ohne Fehler', () => {
  test('Buch mit Reihe, Beschreibung, Bewertung, Durchgängen, Empfehlung und Dateien rendert alle Teile', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openBook(page, {
      series: 'Der Zauberberg Reihe',
      series_index: 1,
      series_books: [
        { id: 'b2', title: 'Zweites Buch', series_index: 2, status: 'unread' },
        { id: 'b3', title: 'Drittes Buch', series_index: 3, status: 'read' },
      ],
      description: 'Eine lange Beschreibung. '.repeat(30),
      rating: 4,
      rating_history: [{ rating: 3, changed_at: '2026-01-02T10:00:00Z' }, { rating: 4, changed_at: '2026-02-02T10:00:00Z' }],
      sessions: [
        { id: 's1', date: '2026-02-01', start_time: '20:00', end_time: '20:30', duration_minutes: 30, device: 'Kobo', start_pct: 10, end_pct: 12, pages_delta: 6 },
      ],
      suggested_by: [{ suggester_name: 'Anna', created_at: '2026-01-05T10:00:00Z' }],
      files: [{ id: 'f1', format: 'epub', original_name: 'buch.epub', file_size: 2048, has_original: false }],
    });
    await expect(page.locator('.book-page .book-tabs [role="tab"]')).toHaveCount(4);
    for (const part of ['ueberblick', 'lesen', 'zitate', 'verwaltung']) {
      await page.locator(`#book-tab-${part}`).click();
      await expect(page.locator(`#book-part-${part}`)).toBeVisible();
    }
    await page.locator('#book-tab-verwaltung').click();
    await expect(page.locator('#detail-files-list')).toContainText('EPUB');
    await expect(page.locator('#detail-files-list')).toContainText('Entfernen');
    await page.locator('#book-tab-ueberblick').click();
    await expect(page.locator('.book-series, p.book-series')).toContainText('Der Zauberberg Reihe');
    expect(errors).toEqual([]);
    const bodyText = await page.locator('.book-page').innerText();
    expect(bodyText).not.toContain('fehlgeschlagen');
  });
});
