import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import * as fx from './fixtures.mjs';

const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');

async function asAdmin(page) {
  await page.route('**/api/me', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ...fx.me, is_admin: true, open_public_requests: 0, features: {} }),
  }));
}

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.unknownApi = [];
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page, { unknown: testInfo.unknownApi });
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Einstellungen: Startseite und Unterseiten (T70, Umbau)', () => {
  test('Startseite listet die Bereiche; Verwaltung fehlt ohne Adminrechte', async ({ page }, testInfo) => {
    await page.goto('/app#/settings');
    await expect(page.locator('.settings-list .settings-row-name')).toHaveText(
      ['Konto', 'Darstellung', 'Bibliothek', 'Geräte und Widgets', 'Hilfe'],
    );
    await expect(page.locator('.settings-row', { hasText: 'Verwaltung' })).toHaveCount(0);
    if (isMobile(testInfo)) {
      // Handy: Liste allein, jede Zeile mindestens 44 px hoch.
      await expect(page.locator('.settings-detail')).toBeHidden();
      const heights = await page.locator('.settings-row').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    } else {
      // Desktop: Liste links, Konto rechts.
      await expect(page.locator('.settings-detail h1')).toHaveText('Konto');
      await expect(page.locator('.settings-row[aria-current="page"]')).toHaveText(/Konto/);
    }
    if (isMobile(testInfo)) await expect(page.locator('#mobile-bottom-nav a[data-tab="dashboard"]')).toHaveAccessibleName('Übersicht');
  });

  test('Admin sieht die Verwaltung als eigene Zeile', async ({ page }) => {
    await asAdmin(page);
    await page.goto('/app#/settings');
    await expect(page.locator('.settings-row', { hasText: 'Verwaltung' })).toBeVisible();
    await page.goto('/app#/settings/verwaltung');
    await expect(page.locator('#sec-admin-drops')).toHaveCount(1);
    await expect(page.locator('#sec-admin-jobs')).toHaveCount(1);
  });

  test('Nicht-Admin landet bei der Verwaltungsadresse auf der Startseite', async ({ page }) => {
    await page.goto('/app#/settings/verwaltung');
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.locator('#sec-admin-drops')).toHaveCount(0);
  });

  test('jede Unterseite hat ihren Titel und die richtigen Abschnitte', async ({ page }, testInfo) => {
    const pages = [
      ['konto', 'Konto', '#sec-profil'],
      ['darstellung', 'Darstellung', '#sec-darstellung'],
      ['bibliothek', 'Bibliothek', '#sec-wartung'],
      ['geraete', 'Geräte und Widgets', '#sec-sync'],
      ['hilfe', 'Hilfe', '#sec-einrichtung'],
    ];
    for (const [key, title, anchor] of pages) {
      await page.goto(`/app#/settings/${key}`);
      await expect(page.locator('.settings-detail h1')).toHaveText(title);
      await expect(page.locator(anchor)).toBeVisible();
      if (isMobile(testInfo)) {
        await expect(page.locator('.settings-nav')).toBeHidden();
      }
    }
  });

  test('Handy: Zurück zu Einstellungen führt zur Liste', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Am Desktop steht die Liste daneben');
    await page.goto('/app#/settings/bibliothek');
    await expect(page.locator('.settings-back')).toHaveText(/Einstellungen/);
    await page.locator('.settings-back').click();
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.locator('.settings-list')).toBeVisible();
  });

  test('Alte Adressen leiten auf die richtige Unterseite weiter', async ({ page }) => {
    await page.goto('/app#/settings/profile');
    await expect(page).toHaveURL(/#\/settings\/konto$/);
    await page.goto('/app#/settings/general?sec=sec-import');
    await expect(page).toHaveURL(/#\/settings\/bibliothek\?sec=sec-import$/);
    await expect(page.locator('#sec-import')).toBeAttached();
    await page.goto('/app#/settings/general?sec=sec-hintergrund');
    await expect(page).toHaveURL(/#\/settings\/darstellung\?sec=sec-hintergrund$/);
    await page.goto('/app#/settings/general?sec=sec-einrichtung');
    await expect(page).toHaveURL(/#\/settings\/hilfe\?sec=sec-einrichtung$/);
    await page.goto('/app#/settings/general');
    await expect(page).toHaveURL(/#\/settings$/);
    await page.goto('/app#/settings/profile?sec=sec-kreis');
    await expect(page).toHaveURL(/#\/settings\/konto\?sec=sec-kreis$/);
  });

  test('Unbekannte Unterseite zeigt die Startseite', async ({ page }) => {
    await page.goto('/app#/settings/gibt-es-nicht');
    await expect(page).toHaveURL(/#\/settings$/);
  });

  test('Darstellung: sechs Hintergründe zuerst, dann alle; Seitenbreite nur am Desktop', async ({ page }, testInfo) => {
    await page.goto('/app#/settings/darstellung');
    await expect(page.locator('#sec-hintergrund .bg-choice')).toHaveCount(6);
    await page.locator('#sec-hintergrund [data-all]').click();
    await expect(page.locator('#sec-hintergrund .bg-choice')).toHaveCount(24);
    await page.locator('#sec-hintergrund [data-all]').click();
    await expect(page.locator('#sec-hintergrund .bg-choice')).toHaveCount(6);
    if (isMobile(testInfo)) {
      await expect(page.locator('#sec-seitenbreite')).toHaveCount(0);
      await expect(page.locator('#sec-seitenleiste')).toHaveCount(0);
    } else {
      await expect(page.locator('#sec-seitenbreite')).toHaveCount(1);
      await expect(page.locator('#sec-seitenleiste')).toHaveCount(1);
    }
  });

  test('Darstellung: gewählter Hintergrund außerhalb der ersten sechs öffnet die volle Auswahl', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('bib_ui_prefs', JSON.stringify({ v: 2, bg: 'konfetti' }));
    });
    await page.goto('/app#/settings/darstellung');
    await expect(page.locator('[data-style="konfetti"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#sec-hintergrund [data-all]')).toHaveAttribute('aria-expanded', 'true');
  });

  test('Cover: Größe und Platzhalter sichtbar, Abzeichen und Schatten eingeklappt', async ({ page }) => {
    await page.goto('/app#/settings/darstellung');
    await expect(page.locator('#settings-covers-slot input[name="cs-size"]')).toHaveCount(3);
    await expect(page.locator('#settings-covers-slot input[name="cs-ph"]').first()).toBeAttached();
    const more = page.locator('#settings-covers-slot details.settings-more');
    await expect(more).not.toHaveAttribute('open', '');
    await expect(page.locator('#settings-covers-slot input[name="cs-shadow"]').first()).toBeHidden();
    await more.locator('summary').click();
    await expect(page.locator('#settings-covers-slot input[name="cs-shadow"]').first()).toBeVisible();
  });

  test('Bibliothek: Import-Optionen sind eingeklappt, Export bleibt sichtbar', async ({ page }) => {
    await page.goto('/app#/settings/bibliothek');
    await expect(page.locator('#gr-phys-tag')).toBeHidden();
    await expect(page.locator('a[href="/api/export/json"]')).toBeVisible();
    await page.locator('#sec-import .settings-more > summary').click();
    await expect(page.locator('#gr-phys-tag')).toBeVisible();
  });

  test('Hilfe: Tastenbefehle nur mit Maus oder Tastatur', async ({ page }, testInfo) => {
    await page.goto('/app#/settings/hilfe');
    await expect(page.locator('#sec-einrichtung')).toBeVisible();
    await expect(page.locator('#sec-version')).toBeVisible();
    if (isMobile(testInfo)) {
      await expect(page.locator('#sec-tastenbefehle')).toHaveCount(0);
    } else {
      await expect(page.locator('#sec-tastenbefehle')).toHaveCount(1);
    }
  });

  test('Geräte: Token erneuern und KOReader-Plugin liegen eingeklappt', async ({ page }) => {
    await page.goto('/app#/settings/geraete');
    await expect(page.locator('#btn-copy-opds')).toBeVisible();
    await expect(page.locator('#btn-rotate-sync-token')).toBeHidden();
    await expect(page.locator('#sec-widgets #wk-create')).toBeVisible();
  });

  test('Profil: Lesekreis-Freigaben erscheinen mit Lesekreis, Zurücksetzen eingeklappt', async ({ page }) => {
    await page.goto('/app#/settings/konto');
    await expect(page.locator('#btn-clear-wl-res')).toBeHidden();
    await expect(page.locator('#prof-visibility-summary')).toHaveCount(0);
  });

  test('Profil: "Aktuell am Lesen öffentlich" wird gespeichert', async ({ page }) => {
    let sent = null;
    await page.route('**/api/me/settings', async (route) => {
      sent = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...sent, username: 'tester' }),
      });
    });
    await page.goto('/app#/settings/konto');
    const readBox = page.locator('#prof-public-reading');
    await expect(readBox).not.toBeChecked();
    await expect(page.locator('#profile-settings-form')).toContainText('Aktuell am Lesen öffentlich');
    await readBox.check();
    await page.locator('#profile-settings-form button[type="submit"]').click();
    await expect.poll(() => sent?.public_reading).toBe(true);
    expect(sent.public_profile).toBe(true);
  });
});

test.describe('Konto in der Seitenleiste (T74)', () => {
  test('Name im Header führt zu den Kontoeinstellungen', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Header');
    await page.goto('/app#/');
    await page.locator('.user-menu-slot--desk [data-um-open]').click();
    await expect(page).toHaveURL(/#\/settings\/konto$/);
    await expect(page.locator('.user-pill-caret')).toHaveCount(0);
  });

  test('Ein Knopf für Einstellungen und Konto, Darstellung liegen in der Seitenleiste', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Spalte');
    await page.goto('/app#/');
    await expect(page.locator('#sb-display [data-theme]')).toHaveCount(3);
    const link = page.locator('#btn-open-tools');
    await expect(link).not.toHaveAttribute('aria-current', 'page');
    await link.click();
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.locator('.settings-detail h1')).toHaveText('Konto');
    await expect(link).toHaveAttribute('aria-current', 'page');
    await page.goto('/app#/stats');
    await expect(link).not.toHaveAttribute('aria-current', 'page');
    await page.locator('[data-um-open]').click();
    await expect(page.locator('.settings-detail h1')).toHaveText('Konto');
  });

  test('Scheitert schon die erste Seite beim Start, bleibt der genaue Hinweis stehen', async ({ page }, testInfo) => {
    await page.route('**/js/settings-pages.js', (r) => r.abort());
    await page.goto('/app#/settings');
    await expect(page.getByRole('alert').filter({ hasText: 'konnte nicht geöffnet werden' })).toBeVisible();
    await expect(page.locator('#boot-retry')).toHaveCount(0);
    testInfo.pageErrors.length = 0;
  });

  test('Lässt sich eine Seite nicht laden, erscheint ein Hinweis statt nichts', async ({ page }, testInfo) => {
    await page.route('**/js/settings-pages.js', (r) => r.abort());
    await page.goto('/app#/stats');
    await page.evaluate(() => { location.hash = '#/settings'; });
    await expect(page.getByRole('alert').filter({ hasText: 'konnte nicht geöffnet werden' })).toBeVisible();
    await expect(page.locator('#route-reload')).toBeVisible();
    testInfo.pageErrors.length = 0;
  });
});

test.describe('Hintergrund (T73)', () => {
  test('Stil und Intensität wirken sofort und bleiben nach Reload erhalten', async ({ page }) => {
    await page.goto('/app#/settings/darstellung');
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'sanft');
    await page.locator('[data-style="warm"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'warm');
    await expect(page.locator('[data-style="warm"]')).toHaveAttribute('aria-pressed', 'true');
    const range = page.locator('#sec-hintergrund [data-intensity]');
    await range.fill('80');
    await range.dispatchEvent('change');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'warm');
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--bg-int').trim())).toBe('80');
    await page.goto('/app#/settings/darstellung');
    await page.locator('[data-style="schlicht"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-bg', 'schlicht');
  });
});
