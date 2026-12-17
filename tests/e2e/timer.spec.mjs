import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { appBooks } from './fixtures.mjs';

// Lese-Timer: Start auf der Buchseite, Leiste unter dem Header, Stoppdialog, Konflikt bei
// einem zweiten Buch, Widget auf der Übersicht und Offline-Verhalten.

const BOOK = appBooks[0].id;
const OTHER = appBooks[1].id;

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

const stopRequest = (page) => page.waitForRequest((r) => r.url().endsWith('/api/me/timer/stop') && r.method() === 'POST');

test('Start auf der Buchseite zeigt die Leiste, Stoppen speichert Minuten und Seite', async ({ page }) => {
  await page.goto(`/app#/book/${BOOK}`);
  const startBtn = page.locator('#btn-timer-start');
  await expect(startBtn).toHaveText('Timer starten');
  await startBtn.click();

  const strip = page.locator('#reading-timer-strip');
  await expect(strip).toBeVisible();
  await expect(strip.locator('.rt-title')).toContainText(appBooks[0].title.slice(0, 10));
  // Zehn Minuten laufen bereits (Mock), die Uhr zeigt mm:ss.
  await expect(strip.locator('[data-timer-clock]')).toHaveText(/^1[0-9]:\d\d$/);
  await expect(page.locator('#btn-timer-start')).toHaveText('Lesezeit beenden');

  await strip.getByRole('button', { name: 'Stoppen' }).click();
  const dialog = page.locator('#modal-dialog');
  await expect(dialog).toBeVisible();
  const minutes = dialog.locator('#rt-minutes');
  await expect(minutes).toHaveValue(/^1[0-9]$/);
  // „Gelesen bis Seite“ ist mit dem aktuellen Stand vorausgefüllt.
  await expect(dialog.locator('#rt-until')).toHaveValue(String(appBooks[0].current_page ?? ''));

  await dialog.locator('#rt-until').fill(String((appBooks[0].current_page ?? 0) + 15));
  const req = stopRequest(page);
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  const body = (await req).postDataJSON();
  expect(body.until_page).toBe((appBooks[0].current_page ?? 0) + 15);
  expect(body.minutes).toBeGreaterThanOrEqual(10);

  await expect(page.locator('#modal-dialog')).toBeHidden();
  await expect(page.locator('#reading-timer-strip')).toBeHidden();
});

test('Pause und Weiter ändern die Leiste', async ({ page }) => {
  await page.goto(`/app#/book/${BOOK}`);
  await page.locator('#btn-timer-start').click();
  const strip = page.locator('#reading-timer-strip');
  await expect(strip).toBeVisible();
  await strip.getByRole('button', { name: 'Pause' }).click();
  await expect(strip.getByRole('button', { name: 'Weiter' })).toBeVisible();
  await expect(strip.locator('.rt-label')).toHaveText('Pause');
  await strip.getByRole('button', { name: 'Weiter' }).click();
  await expect(strip.getByRole('button', { name: 'Pause' })).toBeVisible();
});

test('Zweites Buch: Start ist gesperrt und nennt das laufende Buch', async ({ page }) => {
  await page.goto(`/app#/book/${BOOK}`);
  await page.locator('#btn-timer-start').click();
  await expect(page.locator('#reading-timer-strip')).toBeVisible();

  await page.goto(`/app#/book/${OTHER}`);
  await expect(page.locator('#btn-timer-start')).toBeDisabled();
  await expect(page.locator('.rt-book-start')).toContainText('läuft schon ein Timer');
});

test('Ohne Minuten unter einer Minute wird der Dialog mit Fehlermeldung abgefangen', async ({ page }) => {
  await page.goto(`/app#/book/${BOOK}`);
  await page.locator('#btn-timer-start').click();
  await page.locator('#reading-timer-strip').getByRole('button', { name: 'Stoppen' }).click();
  const dialog = page.locator('#modal-dialog');
  await dialog.locator('#rt-minutes').fill('0');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(dialog.locator('#rt-error')).toHaveText('Bitte 1 bis 1440 Minuten angeben.');
  await expect(page.locator('#modal-dialog')).toBeVisible();
});

test('Verwerfen speichert nichts', async ({ page }) => {
  let stops = 0;
  page.on('request', (r) => { if (r.url().endsWith('/api/me/timer/stop')) stops += 1; });
  await page.goto(`/app#/book/${BOOK}`);
  await page.locator('#btn-timer-start').click();
  await page.locator('#reading-timer-strip').getByRole('button', { name: 'Stoppen' }).click();
  await page.locator('#modal-dialog').getByRole('button', { name: 'Verwerfen' }).click();
  await expect(page.locator('#reading-timer-strip')).toBeHidden();
  expect(stops).toBe(0);
});

test('Widget „Lese-Timer“ startet das zuletzt gelesene Buch', async ({ page }) => {
  await page.route('**/api/me/widgets', (r) => r.fulfill({
    json: { layout: [{ id: 'timer', size: 's' }], known: [] },
  }));
  await page.goto('/app#/dashboard');
  const widget = page.locator('.rt-widget-host');
  await expect(widget.getByRole('button', { name: 'Lesen starten' })).toBeVisible();
  await widget.getByRole('button', { name: 'Lesen starten' }).click();
  await expect(widget).toContainText('Läuft gerade');
  await expect(widget.locator('[data-timer-clock]')).toBeVisible();
});

test('Offline ist der Start-Knopf deaktiviert', async ({ page }) => {
  await page.goto(`/app#/book/${BOOK}`);
  await expect(page.locator('#btn-timer-start')).toBeEnabled();
  await page.context().setOffline(true);
  await expect(page.locator('#btn-timer-start')).toBeDisabled();
  await expect(page.locator('.rt-book-start')).toContainText('Offline nicht möglich');
  await page.context().setOffline(false);
  await expect(page.locator('#btn-timer-start')).toBeEnabled();
});
