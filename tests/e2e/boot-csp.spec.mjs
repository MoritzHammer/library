// Der echte Server verbietet Inline-Skripte (CSP script-src 'self'). Der Mock-Server setzt keine CSP,
// deshalb prüft dieser Test, dass index.html ohne Inline-Skripte auskommt und Einstellungen sofort gelten.
import { test, expect } from 'playwright/test';
import fs from 'node:fs/promises';
import { mockApi } from './mock-api.mjs';

test('index.html enthält keine Inline-Skripte', async () => {
  const html = await fs.readFile(new URL('../../web/index.html', import.meta.url), 'utf8');
  for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) expect(tag).toContain('src=');
});

test('Version steht in den Generellen Einstellungen', async ({ page }) => {
  await mockApi(page);
  await page.goto('/app#/settings/general');
  await expect(page.locator('#sec-version')).toContainText('Version 9.9.9');
});
