import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { publicLibraryBooks, publicLibrary } from './fixtures.mjs';

// T08: Bereiche direkt erreichbar, begrenzte Startmenge, Suche über alles.

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Bereichsnavigation ist sofort sichtbar und führt zum Bestand', async ({ page }) => {
  await page.goto('/u/anna');
  const nav = page.locator('.pub-section-nav');
  await expect(nav).toBeVisible();
  await expect(nav).toBeInViewport();
  await expect(nav.locator('[data-section="public-library-section"]')).toContainText(String(publicLibraryBooks.length));

  await nav.locator('[data-section="public-library-section"]').click();
  await expect(page).toHaveURL(/#public-library-section$/);
  await expect(page.locator('#pub-filter-q')).toBeInViewport();
  await expect(page.locator('#public-library-section')).toBeFocused();
});

test('Startmenge begrenzt, weitere Karten nachladbar, Fokus auf erster neuer Karte', async ({ page }) => {
  await page.goto('/u/anna');
  const cards = page.locator('#pub-library-grid .book-grid > *');
  await expect(cards).toHaveCount(24);
  await expect(page.locator('#pub-library-count')).toHaveText(`${publicLibraryBooks.length} von ${publicLibraryBooks.length}`);

  await page.locator('#pub-library-more').click();
  await expect(cards).toHaveCount(48);
  await expect(cards.nth(24).locator('a, button').first()).toBeFocused();
  await page.locator('#pub-library-more').click();
  await expect(cards).toHaveCount(publicLibraryBooks.length);
  await expect(page.locator('#pub-library-more')).toHaveCount(0);

  const wishes = page.locator('#pub-wishlist-grid .book-grid > *');
  await expect(wishes).toHaveCount(8);
  await page.locator('#pub-wishlist-more').click();
  await expect(wishes).toHaveCount(16);
  await expect(page.locator('#pub-wishlist-grid [data-reserve-wl]').first()).toBeVisible();
});

test('Suche erfasst auch nicht gerenderte Karten', async ({ page }) => {
  await page.goto('/u/anna');
  const late = publicLibraryBooks[55];
  await expect(page.locator('#pub-library-grid')).not.toContainText(late.title);
  await page.locator('#pub-filter-q').fill(late.title);
  await expect(page.locator('#pub-library-count')).toHaveText(`1 von ${publicLibraryBooks.length}`);
  await expect(page.locator('#pub-library-grid')).toContainText(late.title);
  // Suche zurücksetzen startet wieder mit der begrenzten Menge.
  await page.locator('#pub-filter-q').fill('');
  await expect(page.locator('#pub-library-grid .book-grid > *')).toHaveCount(24);
});

test('Direktlink auf Bereich und Zurück-Navigation', async ({ page }) => {
  await page.goto('/u/anna#public-library-section');
  await expect(page.locator('#pub-filter-q')).toBeInViewport();
  await expect(page.locator('#public-library-section')).toBeFocused();

  await page.locator('.pub-section-nav [data-section="wishlist"]').click();
  await expect(page).toHaveURL(/#wishlist$/);
  await page.goBack();
  await expect(page).toHaveURL(/#public-library-section$/);
  await expect(page.locator('#public-library-section')).toBeFocused();
});

test('Tastaturbedienung der Bereichsnavigation', async ({ page }) => {
  await page.goto('/u/anna');
  const link = page.locator('.pub-section-nav [data-section="reading"]');
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#reading$/);
  await expect(page.locator('#reading')).toBeFocused();
});

test('Leere Bereiche zeigen Hinweise und Zähler 0', async ({ page }) => {
  await page.goto('/u/leer');
  await expect(page.locator('.pub-section-nav [data-section="wishlist"]')).toContainText('0');
  await expect(page.locator('#wishlist')).toContainText('aktuell leer');
  await expect(page.locator('#reading')).toContainText('liest gerade kein Buch');
  await expect(page.locator('#pub-library-grid')).toContainText('Keine Bücher');
  await expect(page.locator('#pub-library-more')).toHaveCount(0);
  await expect(page.locator('#pub-wishlist-more')).toHaveCount(0);
});

test('Wunschliste blockiert die Bestandsuche nicht (390 px)', async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith('mobile'));
  await page.goto('/u/anna');
  // Vorher lag die Suche hinter allen Wünschen; jetzt höchstens 8 Wunschkarten davor.
  expect(publicLibrary.wishlist.length).toBeGreaterThan(8);
  await expect(page.locator('#pub-wishlist-grid .book-grid > *')).toHaveCount(8);
});

test('Nur "Aktuell am Lesen" öffentlich: nur der Lesebereich ist sichtbar', async ({ page }) => {
  await page.goto('/u/leser');
  await expect(page.locator('#reading')).toContainText('Aktuelles Buch');
  await expect(page.locator('#public-library-section')).toHaveCount(0);
  await expect(page.locator('#wishlist')).toHaveCount(0);
  await expect(page.locator('.pub-section-nav')).toHaveCount(0);
  await expect(page.locator('.page-head')).toContainText('Bibliothek privat');
});

test('Nutzerauswahl ohne sichtbares Label, Name per aria-label', async ({ page }) => {
  await page.goto('/u/anna');
  const select = page.locator('#pub-user-select');
  await expect(select).toHaveAttribute('aria-label', 'Nutzer');
  await expect(page.locator('label[for="pub-user-select"]')).toHaveCount(0);
  // Der Nutzer mit nur "Aktuell am Lesen" ist auswählbar.
  await expect(select.locator('option[value="leser"]')).toHaveCount(1);
});

test('PIN-Feld ohne sichtbares Label, mit aria-label und Platzhalter', async ({ page }) => {
  await page.route('**/api/public/drops', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ enabled: true, files: [], pin_required: true, unlocked: false }),
  }));
  await page.goto('/');
  const input = page.locator('#pub-drops-pin-input');
  await expect(input).toHaveAttribute('aria-label', 'PIN');
  await expect(input).toHaveAttribute('placeholder', 'PIN eingeben …');
  await expect(page.locator('label[for="pub-drops-pin-input"]')).toHaveCount(0);
  await expect(page.locator('#pub-drops-pin-form button[type="submit"]')).toBeVisible();
});
