import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// Levels 0 bis 4 an aufeinanderfolgenden Tagen der aktuellen Woche.
function activityWithLevels() {
  const today = new Date();
  const daily = [1, 2, 3, 4].map((level, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - i - 1);
    return { date: d.toISOString().slice(0, 10), pages: level * 10, minutes: 0, level, estimated: false, entries: 1 };
  });
  return { year: null, today: today.toISOString().slice(0, 10), today_pages: 0, today_minutes: 0, today_entries: 0, current_streak: 0, longest_streak: 0, total_reading_days: daily.length, daily, recent: [], book_speeds: [] };
}

const MODES = {
  day: { theme: 'day', bunt: '0' },
  night: { theme: 'night', bunt: '0' },
  bunt: { theme: 'day', bunt: '1' },
  'bunt-night': { theme: 'night', bunt: '1' },
};

function parse(rgb) {
  // Chrome liefert color-mix() als color(srgb 0..1 ...), sonst rgb(0..255).
  const srgb = rgb.startsWith('color(');
  const nums = rgb.match(/[\d.]+/g).slice(0, 3).map(Number);
  const [r, g, b] = srgb ? nums.map((x) => x * 255) : nums;
  return { r, g, b, lum: 0.2126 * r + 0.7152 * g + 0.0722 * b };
}

async function cellColors(page) {
  return page.evaluate(() => {
    const out = {};
    for (const lvl of [0, 1, 2, 3, 4]) {
      const el = document.querySelector(`.hm-cell--${lvl}:not(.hm-cell--empty)`);
      out[lvl] = el ? getComputedStyle(el).backgroundColor : null;
    }
    return out;
  });
}

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: [] });
  await page.route('**/api/activity**', (r) => r.fulfill({ json: activityWithLevels() }));
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

for (const [name, mode] of Object.entries(MODES)) {
  test(`Heatmap im Modus ${name}: Skala passt zum Modus, nie schwarz im Tagmodus`, async ({ page }) => {
    await page.addInitScript(({ theme, bunt }) => {
      localStorage.setItem('mh_theme', theme);
      localStorage.setItem('lib_bunt_mode', bunt);
    }, mode);
    await page.goto('/app#/stats');
    await expect(page.locator('.hm-cell--4').first()).toBeAttached();
    const colors = await cellColors(page);
    const c = Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, parse(v)]));
    const night = mode.theme === 'night';
    if (!night) {
      for (const k of Object.keys(c)) {
        expect(c[k].lum, `Level ${k} im Tagmodus darf nicht dunkel sein`).toBeGreaterThan(60);
      }
      // Leere Tage hell und neutral, mehr gelesen ist deutlich kräftiger.
      expect(c[0].lum).toBeGreaterThan(c[4].lum + 40);
      expect(c[4].g).toBeGreaterThan(c[4].r);
    } else {
      // Nachtmodus: mehr gelesen = heller.
      expect(c[4].lum).toBeGreaterThan(c[2].lum);
      expect(c[2].lum).toBeGreaterThan(c[1].lum);
    }
    // Heatmap-Hintergrund ist im Tagmodus hell.
    const bg = parse(await page.evaluate(() => getComputedStyle(document.querySelector('.heatmap-inner')).backgroundColor));
    if (!night) expect(bg.lum).toBeGreaterThan(200);
    await expect(page.locator('.hm-legend')).toBeVisible();
  });
}
