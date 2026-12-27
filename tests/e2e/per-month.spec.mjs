import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const CASES = {
  'viele Bücher im Monat': [6, 4, 4, 6, 5, 3, 8, 2, 0, 1, 5, 5],
  'mehr als acht Bücher im Monat': [12, 4, 8, 1, 0, 9, 3, 0, 0, 0, 0, 2],
};

for (const [name, counts] of Object.entries(CASES)) {
  for (const size of ['m', 'l']) {
    test(`Bücher pro Monat (${size}): Stapel bleiben unter der Jahreszahl, ${name}`, async ({ page }, testInfo) => {
      await page.clock.setFixedTime(new Date('2026-12-27T13:00:00+01:00'));
      await mockApi(page, { unknown: [] });
      const books = counts.flatMap((n, m) => Array.from({ length: n }, (_, k) => ({
        ...fx.appBooks[0], id: `b${m}-${k}`, has_cover: false, status: 'read', finished_at: `2026-${String(m + 1).padStart(2, '0')}-10`,
      })));
      await page.route('**/api/books', (r) => r.fulfill({ json: books }));
      await page.route('**/api/me/widgets', (r) => r.fulfill({ json: { layout: [{ id: 'per_month', size }] } }));
      await page.goto('/app#/dashboard');
      const card = page.locator('[data-widget-id="per_month"]');
      await expect(card.locator('.dash-w-big')).toContainText(`${books.length} in 2026`);
      if (process.env.SHOT) await card.screenshot({ path: `${process.env.SHOT}-${testInfo.project.name}-${size}-${Math.max(...counts)}.png` });

      const box = await card.evaluate((el) => {
        const rect = (e) => e.getBoundingClientRect();
        const cols = [...el.querySelectorAll('.dash-stack-col')];
        return {
          headline: rect(el.querySelector('.dash-w-big')).bottom,
          top: Math.min(...[...el.querySelectorAll('.dash-spine, .dash-stack-more')].map((e) => rect(e).top)),
          spines: cols.map((c) => c.querySelectorAll('.dash-spine').length),
          heights: [...el.querySelectorAll('.dash-spine')].map((e) => rect(e).height),
          gaps: cols.map((c) => {
            const last = Math.max(0, ...[...c.querySelectorAll('.dash-spine')].map((e) => rect(e).bottom));
            return last ? rect(c.querySelector('.meta-label')).top - last : null;
          }).filter((g) => g !== null),
        };
      });
      expect(box.top).toBeGreaterThanOrEqual(box.headline);
      expect(box.spines).toEqual(counts.map((n) => Math.min(n, 8)));
      // Gleich hohe Buchrücken in allen Monaten, sonst wären die Stapel nicht vergleichbar.
      expect(Math.min(...box.heights)).toBeGreaterThanOrEqual(2);
      expect(Math.max(...box.heights) - Math.min(...box.heights)).toBeLessThan(0.5);
      // Alle Stapel stehen auf derselben Grundlinie.
      expect(Math.max(...box.gaps) - Math.min(...box.gaps)).toBeLessThan(0.5);
    });
  }
}
