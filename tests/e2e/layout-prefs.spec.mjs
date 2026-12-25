import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

// Seitenleiste (Reihenfolge, Abmelden, Seite, Höhe), Hintergründe, Seitenbreite, Buchcover-Größe, Lesekreis-Begriff.

const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Seitenleiste: Aufbau', () => {
  test('Darstellung und Suche stehen oben, Abmelden ganz unten', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    await expect(page.locator('#btn-sb-logout')).toBeVisible();
    const labels = await page.locator('#app-sidebar > .app-sidebar-inner > section, #app-sidebar > .app-sidebar-inner > nav').evaluateAll(
      (els) => els.map((el) => el.getAttribute('aria-label')),
    );
    expect(labels).toEqual(['Darstellung', 'Suche', 'Ansicht', 'Aktionen', 'Schnellzugriff']);
    await expect(page.locator('#app-sidebar > .app-sidebar-inner > :last-child #btn-sb-logout')).toBeVisible();
    await expect(page.locator('.sb-actions #btn-open-tools')).toHaveAttribute('href', '#/settings');
    await expect(page.locator('.sb-actions a')).toHaveCount(1);
  });

  test('Abmelden ist erreichbar (Seitenleiste, auf dem Handy unter Mehr)', async ({ page }, testInfo) => {
    await page.goto('/app#/');
    if (isMobile(testInfo)) {
      await page.locator('#mobile-bottom-nav a[data-tab="mehr"]').click();
      await expect(page.locator('[data-more-action="logout"]')).toBeVisible();
      return;
    }
    await expect(page.locator('#btn-sb-logout')).toBeVisible();
  });

  test('Ohne Anmeldung (AUTH_MODE=none) fehlt der Abmelden-Knopf', async ({ page }) => {
    await page.route('**/api/me', (route) => route.fulfill({ json: { ...fx.me, auth_mode: 'none' } }));
    await page.goto('/app#/');
    await expect(page.locator('#btn-open-tools')).toBeAttached();
    await expect(page.locator('#btn-sb-logout')).toHaveCount(0);
  });

  test('Abmelden leitet zum Login-Dienst weiter', async ({ page }, testInfo) => {
    await page.goto('/app#/');
    const req = page.waitForRequest((r) => r.url().includes('/logout'));
    if (isMobile(testInfo)) {
      await page.locator('#mobile-bottom-nav a[data-tab="mehr"]').click();
      await page.locator('[data-more-action="logout"]').click();
    } else {
      await page.locator('#btn-sb-logout').click();
    }
    expect((await req).url()).toContain('/authelia/logout?rd=');
  });
});

test.describe('Seitenleiste: Seite und Speicherung', () => {
  test('Standard ist rechts', async ({ page }) => {
    await page.goto('/app#/');
    await expect(page.locator('html')).toHaveAttribute('data-sidebar-side', 'right');
  });

  test('Alter gespeicherter Wert "links" wird einmal verworfen', async ({ page }) => {
    await page.goto('/app#/');
    await page.evaluate(() => localStorage.setItem('bib_ui_prefs', JSON.stringify({
      bg: 'sanft', bgIntensity: 40, sidebarDefault: 'open', sidebarSide: 'left', sidebarOpen: null,
    })));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-sidebar-side', 'right');
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bib_ui_prefs')));
    expect(stored.v).toBe(2);
    expect(stored).not.toHaveProperty('sidebarSide');
  });

  test('Ausdrücklich gespeichertes "links" bleibt links', async ({ page }) => {
    await page.goto('/app#/');
    await page.evaluate(() => localStorage.setItem('bib_ui_prefs', JSON.stringify({ v: 2, sidebarSide: 'left' })));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-sidebar-side', 'left');
  });

  test('Werte im Standard werden nicht mitgespeichert', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Einstellung');
    await page.goto('/app#/settings/darstellung');
    await page.locator('[data-style="sanft"]').click();
    await page.locator('[data-sb-side="right"]').click();
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bib_ui_prefs')));
    expect(stored).toEqual({ v: 2 });
  });
});

test.describe('Seitenleiste: Höhe und Position (Desktop)', () => {
  test('Füllt die Höhe und bewegt sich beim Scrollen nicht', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/app#/settings/darstellung');
    const box = () => page.locator('#app-sidebar').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, width: r.width, header: document.getElementById('site-header').getBoundingClientRect().bottom };
    });
    await expect(page.locator('#sec-hintergrund')).toBeVisible();
    const before = await box();
    expect(before.width).toBe(272);
    expect(before.top).toBeCloseTo(before.header, 0);
    expect(before.bottom).toBeCloseTo(800, 0);

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    const after = await box();
    expect(after).toEqual(before);
  });

  test('Ist der Inhalt höher als das Fenster, scrollt die Spalte intern', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.setViewportSize({ width: 1280, height: 500 });
    await page.goto('/app#/');
    const overflow = await page.locator('#app-sidebar').evaluate((el) => getComputedStyle(el).overflowY);
    expect(overflow).toBe('auto');
  });
});

test.describe('Hintergründe und Seitenbreite', () => {
  test('Jeder Hintergrund ist als Vorschau-Kachel wählbar', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Einstellung');
    await page.goto('/app#/settings/darstellung');
    const choices = page.locator('[data-style]');
    await expect(choices).toHaveCount(6);
    await page.locator('#sec-hintergrund [data-all]').click();
    await expect(choices).toHaveCount(24);
    await expect(page.locator('.bg-choice .bg-tile')).toHaveCount(24);
    await page.locator('[data-style="konfetti"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'konfetti');
    await expect(page.locator('[data-style="konfetti"]')).toHaveAttribute('aria-pressed', 'true');
  });

  test('Seitenbreite wirkt sofort und bleibt nach Neuladen', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/app#/settings/darstellung');
    await page.locator('.settings-width-group [data-page-width="schmal"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-page-width', 'schmal');
    await expect(page.locator('.settings-width-group [data-page-width="schmal"]')).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-page-width', 'schmal');
    const narrow = await page.locator('#view-root').evaluate((el) => el.getBoundingClientRect().width);
    await page.goto('/app#/settings/darstellung');
    await page.locator('.settings-width-group [data-page-width="voll"]').click();
    const full = await page.locator('#view-root').evaluate((el) => el.getBoundingClientRect().width);
    expect(full).toBeGreaterThan(narrow);
    await page.locator('.settings-width-group [data-page-width="standard"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-page-width', 'standard');
  });
});

test.describe('Größe der Buchcover', () => {
  test('Klein, Mittel und Groß wirken und bleiben nach Neuladen', async ({ page }) => {
    await page.goto('/app#/settings/darstellung');
    const covers = page.locator('#settings-covers-slot');
    await expect(covers.locator('input[name="cs-size"]')).toHaveCount(3);
    await covers.locator('input[name="cs-size"][value="klein"]').check();
    await expect(page.locator('html')).toHaveAttribute('data-cover-size', 'klein');
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cover-scale').trim())).toBe('0.72');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-cover-size', 'klein');
    await page.goto('/app#/settings/darstellung');
    await page.locator('#settings-covers-slot input[name="cs-size"][value="gross"]').check();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cover-scale').trim())).toBe('1.3');
    await page.locator('#settings-covers-slot input[name="cs-size"][value="mittel"]').check();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cover-scale').trim())).toBe('1');
  });

  test('Handy: Cover-Raster läuft nicht über', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Handy-Breite');
    await page.goto('/app#/');
    await page.evaluate(() => document.documentElement.setAttribute('data-cover-size', 'gross'));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe('Lesekreis', () => {
  test('Suche findet den Lesekreis unter seinem neuen Namen', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Suche');
    await page.goto('/app#/');
    await page.locator('#gs-input').fill('kreis');
    await expect(page.locator('#gs-list [role="option"]', { hasText: 'Lesekreis' }).first()).toBeVisible();
  });
});
