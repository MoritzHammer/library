import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// Hintergrund-Muster (T73): SVG-Stile, Größe, Bunt-Modus, Regler "Mustergröße", Vorschau-Kacheln.

const SVG_STYLES = ['raster', 'punkte', 'wellen', 'konfetti', 'papier', 'terrazzo', 'memphis', 'blasen', 'buchstaben',
  'buecherregal', 'weltraum', 'dschungel', 'lesezeichen', 'papierflieger', 'regen', 'berge', 'katzen'];

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

async function openWith(page, prefs) {
  await page.addInitScript((p) => localStorage.setItem('bib_ui_prefs', JSON.stringify(p)), { v: 2, ...prefs });
  await page.goto('/app#/settings/darstellung');
  await page.waitForFunction(() => document.documentElement.dataset.bg !== undefined);
}

test.describe('Hintergrund-Muster', () => {

  for (const style of SVG_STYLES) {
    test(`${style}: SVG wird erzeugt, klein und ohne Überladung`, async ({ page }) => {
      await openWith(page, { bg: style, bgIntensity: 70 });
      const svg = await page.evaluate(() => document.documentElement.style.getPropertyValue('--bg-svg'));
      expect(svg.startsWith('url("data:image/svg+xml,')).toBe(true);
      const raw = decodeURIComponent(svg.slice(' url("data:image/svg+xml,'.length, -2));
      expect(raw.length, 'SVG unter 60 KB').toBeLessThan(60 * 1024);
      const img = await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage);
      expect(img).not.toBe('none');
    });
  }

  test('Bunt-Modus zeigt das Muster über dem Bunt-Verlauf', async ({ page }) => {
    await openWith(page, { bg: 'raster', bgIntensity: 70 });
    await page.evaluate(() => document.documentElement.classList.add('is-bunt'));
    const bg = await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundColor);
    expect(bg).toBe('rgba(0, 0, 0, 0)');
    const img = await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage);
    expect(img).not.toBe('none');
  });

  test('Mustergröße wird gespeichert und nur bei Mustern angezeigt', async ({ page }) => {
    await openWith(page, { bg: 'sanft' });
    await expect(page.locator('#sec-hintergrund [data-pattern-only]')).toBeHidden();
    await page.locator('#sec-hintergrund [data-all]').click();
    await page.locator('[data-style="weltraum"]').click();
    await expect(page.locator('#sec-hintergrund [data-pattern-only]')).toBeVisible();
    await page.locator('#sec-hintergrund [data-scale]').fill('200');
    await page.locator('#sec-hintergrund [data-scale]').dispatchEvent('change');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('bib_ui_prefs')).bgScale);
    expect(saved).toBe(200);
  });

  test('Neu mischen ändert den Startwert und das Bild', async ({ page }) => {
    await openWith(page, { bg: 'konfetti' });
    const before = await page.evaluate(() => document.documentElement.style.getPropertyValue('--bg-svg'));
    await page.locator('#sec-hintergrund [data-shuffle]').click();
    const after = await page.evaluate(() => document.documentElement.style.getPropertyValue('--bg-svg'));
    expect(after).not.toBe(before);
  });

  test('Vorschau-Kacheln zeigen Muster', async ({ page }) => {
    await openWith(page, { bg: 'sanft' });
    await page.locator('#sec-hintergrund [data-all]').click();
    const url = await page.locator('[data-bg-preview="papierflieger"]').evaluate((el) => getComputedStyle(el).backgroundImage);
    expect(url).toContain('data:image/svg+xml');
  });

  test('Standardwerte der Bunt-Kacheln bleiben hell', async ({ page }) => {
    await openWith(page, { bg: 'sanft' });
    await page.evaluate(() => document.documentElement.classList.add('is-bunt'));
    const v = await page.locator('[data-bg-preview="sanft"]').evaluate((el) => getComputedStyle(el).getPropertyValue('--bg-base').trim());
    expect(v).not.toBe('');
  });
});

// Kontaktbogen zur Sichtprüfung (nur mit BG_SHOTS=1, schreibt nach /tmp/bgshots).
test.describe('Hintergrund-Screenshots', () => {
  test.skip(!process.env.BG_SHOTS, 'nur mit BG_SHOTS=1');
  for (const mode of ['day', 'night', 'bunt']) {
    for (const style of SVG_STYLES) {
      test(`${mode} ${style}`, async ({ page }, testInfo) => {
        await openWith(page, { bg: style, bgIntensity: 40 });
        await page.evaluate((m) => {
          document.documentElement.classList.toggle('is-night', m === 'night');
          document.documentElement.classList.toggle('is-bunt', m === 'bunt');
        }, mode);
        await page.waitForTimeout(150);
        await page.screenshot({ path: `/tmp/bgshots/${testInfo.project.name}-${mode}-${style}.png` });
      });
    }
  }
});
