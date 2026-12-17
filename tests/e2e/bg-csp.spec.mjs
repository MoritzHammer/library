import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// CSP des echten Servers (script-src 'self', kein Inline-Skript) auf die App-Seite legen und prüfen,
// dass Muster-Hintergründe, Vorschau-Kacheln und das 3x3-Logo keine Verstöße auslösen.
const CSP = "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'self'";

test('CSP: Muster-Hintergründe und Vorschauen verletzen keine Richtlinie', async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
  await page.route('**/app', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': CSP } });
  });
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective}: ${e.blockedURI}`));
    localStorage.setItem('bib_ui_prefs', JSON.stringify({ v: 2, bg: 'weltraum', bgIntensity: 60 }));
  });
  await page.goto('/app#/settings/darstellung');
  await expect(page.locator('[data-bg-preview="weltraum"]')).toHaveCount(1);
  await page.waitForTimeout(300);
  const cspViolations = await page.evaluate(() => window.__csp);
  expect(cspViolations).toEqual([]);
  const bg = await page.evaluate(() => getComputedStyle(document.body, '::before').backgroundImage);
  expect(bg).not.toBe('none');
  expect(testInfo.pageErrors).toEqual([]);
});
