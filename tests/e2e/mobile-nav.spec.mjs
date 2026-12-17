import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

// Handy-Navigation (T91, T92, „Navigation neu ordnen“): untere Leiste mit fünf Zielen,
// Seite „Mehr“, Seite „Suche“, Filter-Blatt der Bücher-Seite und die Übersicht auf dem Handy.

const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Untere Leiste', () => {
  test('genau fünf Ziele in fester Reihenfolge, volle Namen', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/');
    const links = page.locator('#mobile-bottom-nav a');
    await expect(links).toHaveCount(5);
    const hrefs = await links.evaluateAll((els) => els.map((el) => el.getAttribute('href')));
    expect(hrefs).toEqual(['#/dashboard', '#/', '#/suche', '#/discover', '#/mehr']);
    const names = ['Übersicht', 'Bücher', 'Suche', 'Entdecken', 'Mehr'];
    for (const name of names) {
      await expect(page.locator('#mobile-bottom-nav').getByRole('link', { name, exact: true })).toBeVisible();
    }
  });

  test('Schrift mindestens 11 px, Tippfläche 44 px, kein Abschneiden bei 360 px', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/app#/');
    const metrics = await page.locator('#mobile-bottom-nav a').evaluateAll((els) => els.map((el) => {
      const label = el.querySelector('span:not(.mbn-badge):not(.sr-only)') || el;
      const r = el.getBoundingClientRect();
      return {
        size: parseFloat(getComputedStyle(label).fontSize),
        h: r.height,
        w: r.width,
        overflow: label.scrollWidth > label.clientWidth + 1,
        text: label.textContent.trim(),
      };
    }));
    for (const m of metrics) {
      expect(m.size, m.text).toBeGreaterThanOrEqual(11);
      expect(m.h, m.text).toBeGreaterThanOrEqual(44);
      expect(m.overflow, m.text).toBe(false);
    }
  });

  test('Mehr zeigt einen Punkt, wenn Vorschläge offen sind', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/');
    await expect(page.locator('#mehr-badge')).toBeHidden();
    await page.unroute('**/api/me');
    await page.route('**/api/me', (route) => route.fulfill({ json: { ...fx.me, pending_suggestions: 2 } }));
    await page.reload();
    await expect(page.locator('#mehr-badge')).toBeVisible();
  });

  test('Aktiver Tab: Mehr für Zitate, Statistik und Einstellungen; ein Tipp auf das aktive Ziel führt nach oben', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/quotes');
    await expect(page.locator('#mobile-bottom-nav a[data-tab="mehr"]')).toHaveAttribute('aria-current', 'page');
    await page.goto('/app#/settings/general');
    await expect(page.locator('#mobile-bottom-nav a[data-tab="mehr"]')).toHaveAttribute('aria-current', 'page');
    await page.goto('/app#/');
    await expect(page.locator('#mobile-bottom-nav a[data-tab="overview"]')).toHaveAttribute('aria-current', 'page');
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.locator('#mobile-bottom-nav a[data-tab="overview"]').click();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });
});

test.describe('Seite Mehr', () => {
  test('drei Gruppen, Zeilen tippbar, Konto oben', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/mehr');
    const rows = page.locator('.more-page .more-row');
    await expect(rows.filter({ hasText: 'Statistik' })).toHaveAttribute('href', '#/stats');
    await expect(rows.filter({ hasText: 'Zitate' })).toHaveAttribute('href', '#/quotes');
    await expect(page.locator('.more-group')).toHaveCount(3);
    await expect(page.locator('.more-account')).toContainText('Tester');
    await expect(page.locator('.more-account')).toHaveAttribute('href', '#/settings/profile');
    await expect(rows.filter({ hasText: 'Zufälliges Buch' })).toBeVisible();
    await expect(rows.filter({ hasText: 'Öffentliche Seite' })).toHaveAttribute('target', '_blank');
    await expect(rows.filter({ hasText: 'Abmelden' })).toBeVisible();
    await expect(rows.filter({ hasText: 'Anfragen' })).toHaveCount(0);
  });

  test('Tag, Nacht, Bunt in einer Zeile schaltet das Design', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/mehr');
    await page.locator('.more-mode [data-mode-btn="night"]').click();
    await expect(page.locator('body')).toHaveClass(/is-night/);
    await page.locator('.more-mode [data-mode-btn="day"]').click();
    await expect(page.locator('body')).not.toHaveClass(/is-night/);
  });

  test('Vorschläge öffnen den Dialog, Lesekreis nur mit Anmeldung', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/mehr');
    await page.locator('[data-more-action="suggestions"]').click();
    await expect(page.locator('#modal-backdrop')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#modal-backdrop')).toBeHidden();
    await expect(page.locator('.more-row[href="#/circle"]')).toBeVisible();
  });

  test('Ohne Anmeldung fehlen Lesekreis und Abmelden', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.route('**/api/me', (route) => route.fulfill({ json: { ...fx.me, auth_mode: 'none' } }));
    await page.goto('/app#/mehr');
    await expect(page.locator('.more-row[href="#/circle"]')).toHaveCount(0);
    await expect(page.locator('[data-more-action="logout"]')).toHaveCount(0);
  });
});

test.describe('Seite Suche', () => {
  test('Tippen öffnet die Suche mit Fokus, Treffer sind gruppiert', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/');
    await page.locator('#mobile-bottom-nav a[data-tab="suche"]').click();
    await expect(page).toHaveURL(/#\/suche$/);
    const input = page.locator('#search-input');
    await expect(input).toBeFocused();
    await input.fill('Privatbuch 1');
    await expect(page).toHaveURL(/#\/suche\?q=Privatbuch%201$/);
    await expect(page.locator('#search-results .search-group[aria-label="Bücher"]')).toContainText('Privatbuch 1');
    await expect(page.getByRole('link', { name: /In Büchern nach/ })).toHaveAttribute('href', /#\/textsuche\?q=Privatbuch%201/);
    await expect(page.getByRole('button', { name: /neu hinzufügen/ })).toBeVisible();
  });

  test('Begriff bleibt in der Adresse, Zurück stellt ihn wieder her', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/suche?q=Privatbuch%201');
    await expect(page.locator('#search-input')).toHaveValue('Privatbuch 1');
    await page.locator('#search-results .search-hit').first().click();
    await expect(page).toHaveURL(/#\/book\//);
    await page.goBack();
    await expect(page.locator('#search-input')).toHaveValue('Privatbuch 1');
  });

  test('leeres Feld zeigt Regale und Tags als Schnellwahl, ohne Werbetext', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.route('**/api/shelves', (route) => route.fulfill({ json: [{ id: 's-1', name: 'Sommerlektüre', book_count: 3 }] }));
    await page.goto('/app#/suche');
    await expect(page.locator('[data-search-shelf="s-1"]')).toContainText('Sommerlektüre');
    await expect(page.locator('#search-results')).not.toContainText('Tipp');
  });
});

test.describe('Filter-Blatt und Bücher-Seite (Handy)', () => {
  test('Filter öffnet ein Blatt mit allen Optionen, Zahl zeigt aktive Filter', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/');
    await expect(page.locator('#quick-add-bar')).toBeHidden();
    await expect(page.locator('#filter-q')).toHaveAttribute('placeholder', 'In deinen Büchern suchen …');
    await expect(page.locator('#filter-sheet')).toBeHidden();
    await page.locator('#btn-mobile-filters').click();
    const sheet = page.locator('#filter-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('#btn-sheet-editions')).toBeVisible();
    await expect(sheet.locator('#btn-sheet-bulk')).toBeVisible();
    await expect(sheet.locator('#btn-sheet-reset')).toBeVisible();
    await sheet.locator('[data-status="read"]').click();
    await expect(page.locator('#btn-mobile-filters')).toContainText('Filter (1)');
    await sheet.locator('#btn-sheet-reset').click();
    await expect(page.locator('#btn-mobile-filters')).toHaveText('Filter');
    await page.locator('#btn-filter-sheet-close').click();
    await expect(sheet).toBeHidden();
    await expect(page.locator('#btn-mobile-filters')).toBeFocused();
  });

  test('Esc schließt das Blatt; Mehrere auswählen startet die Auswahl', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/');
    await page.locator('#btn-mobile-filters').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#filter-sheet')).toBeHidden();
    await page.locator('#btn-mobile-filters').click();
    await page.locator('#btn-sheet-bulk').click();
    await expect(page.locator('.bulk-bar')).toBeVisible();
  });

  test('Kopfzeile zeigt nur die Anzahl, Regal-Pfeile fehlen', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/');
    await expect(page.locator('#overview-head-meta')).toHaveText(`${fx.appBooks.length} Bücher`);
    await expect(page.locator('[data-scroll]').first()).toBeHidden();
  });
});

test.describe('Übersicht (Handy)', () => {
  test('ein Hauptknopf, Anpassen am Ende, kein + Buch', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/dashboard');
    await expect(page.locator('#dash-toggle-log')).toContainText('Lesen eintragen');
    await expect(page.locator('#dash-add-book')).toBeHidden();
    await expect(page.locator('#dash-customize')).toBeHidden();
    await expect(page.locator('#dash-log-panel')).toBeHidden();
    await expect(page.locator('#dash-customize-foot')).toBeVisible();
  });
});

test.describe('Buch-Dialog (Handy)', () => {
  test('ISBN scannen steht vorn in den Reitern', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy');
    await page.goto('/app#/');
    await page.locator('#btn-open-add').click();
    await expect(page.locator('#modal-backdrop')).toBeVisible();
    await expect(page.locator('.modal-tabs [data-atab]').first()).toHaveAttribute('data-atab', 'scan');
  });
});
