import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { ME, installReadsFake, seed } from './support/group-reads-fake.mjs';

// Gemeinsam lesen (Lesekreis): Runden, Einladungen, Fortschritt und Spoilerschutz.
// Ein kleiner Fake-Server im Test spiegelt die Antworten von src/circle/group_reads.rs.
// Die Regeln selbst prüfen die Rust-Tests; hier geht es um Anzeige und Bedienung.

test.describe('Gemeinsam lesen im Lesekreis', () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test('Runde anlegen führt zur Detailseite', async ({ page }) => {
    await installReadsFake(page, { rounds: [], nextId: 5 });
    await page.goto('/app#/circle');
    await page.getByRole('tab', { name: 'Gemeinsam lesen' }).click();
    await expect(page.locator('#circle-body')).toContainText('Noch keine gemeinsame Runde');

    await page.locator('#read-new').click();
    const dialog = page.locator('#modal-body');
    await expect(dialog.locator('#read-title')).toBeVisible();
    await dialog.locator('#read-title').fill('Hyperion');
    await dialog.locator('#read-authors').fill('Dan Simmons');
    await dialog.locator('#read-save').click();

    await expect(page).toHaveURL(/#\/circle\/reads\/\d+$/);
    await expect(page.locator('h1.section-title')).toHaveText('Hyperion');
    await expect(page.locator('#read-comment-form')).toBeVisible();
  });

  test('Spoilerschutz: verborgener Kommentar zeigt nur Prozent, aufdecken zeigt genau einen Text', async ({ page }) => {
    await installReadsFake(page);
    await page.goto('/app#/circle/reads/1');
    await expect(page.locator('h1.section-title')).toHaveText('Dune');

    // Tester steht bei 20 %, der Kommentar hängt bei 62 %.
    const hidden = page.locator('.read-comment--hidden');
    await expect(hidden).toContainText('Kommentar ab 62 %');
    await expect(page.locator('body')).not.toContainText('Der Verrat kommt!');
    expect(await page.content()).not.toContain('Der Verrat kommt!');

    await hidden.getByRole('button', { name: 'Trotzdem anzeigen' }).click();
    await expect(page.locator('.read-comment-text', { hasText: 'Der Verrat kommt!' })).toBeVisible();
    // Eigene Kommentare sind immer sichtbar.
    await expect(page.locator('.read-comment-text', { hasText: 'Bin noch am Anfang.' })).toBeVisible();
  });

  test('Einladung: Eingeladener sieht nur die Einladung und tritt mit Hinweis bei', async ({ page }) => {
    const fake = await installReadsFake(page);
    fake.setViewer({ id: 1, username: 'tester', display_name: 'Tester' });
    // Anna ist Ersteller von Runde 2, Tester ist eingeladen.
    await page.goto('/app#/circle/reads/2');
    await expect(page.getByText('Du bist zu dieser Runde eingeladen.')).toBeVisible();
    await expect(page.locator('#read-comments-title')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Geheime Notiz');
    await expect(page.locator('body')).not.toContainText('Spoiler im Verborgenen');

    await page.getByRole('button', { name: 'Einladung annehmen' }).click();
    const dialog = page.locator('#modal-body');
    await expect(dialog).toContainText('Dein Fortschritt in diesem Buch wird in der Runde gezeigt.');
    await dialog.locator('#read-accept-pct').fill('30');
    await dialog.getByRole('button', { name: 'Beitreten und Fortschritt zeigen' }).click();

    await expect(page.locator('#read-comments-title')).toBeVisible();
    await expect(page.locator('#read-progress-title')).toBeVisible();
  });

  test('Ersteller lädt ein und kommentiert mit eigenem Fortschritt', async ({ page }) => {
    const fake = await installReadsFake(page, seed());
    fake.data.rounds[0].members = [{ user: ME, state: 'accepted', progress: 20, book_id: null }];
    await page.goto('/app#/circle/reads/1');
    await expect(page.locator('#read-owner-box')).toBeVisible();
    await page.locator('[data-read-invite]').first().click();
    await expect(page.getByText('Einladung gesendet.')).toBeVisible();

    const form = page.locator('#read-comment-form');
    await expect(form.locator('#read-comment-pct')).toHaveValue('20');
    await form.locator('#read-comment-body').fill('Gleich losgelegt!');
    await form.getByRole('button', { name: 'Kommentieren' }).click();
    await expect(page.locator('.read-comment-text', { hasText: 'Gleich losgelegt!' })).toBeVisible();
  });

  test('Angefangener Kommentar bleibt beim Neuladen der Runde erhalten', async ({ page }) => {
    const fake = await installReadsFake(page, seed());
    fake.data.rounds[0].members = [{ user: ME, state: 'accepted', progress: 20, book_id: null }];
    await page.goto('/app#/circle/reads/1');
    await page.locator('#read-comment-body').fill('Noch nicht fertig');
    await page.locator('[data-read-invite]').first().click();
    await expect(page.getByText('Einladung gesendet.')).toBeVisible();
    await page.waitForTimeout(400);
    await expect(page.locator('#read-comment-body')).toHaveValue('Noch nicht fertig');
    await page.getByRole('button', { name: 'Kommentieren' }).click();
    await expect(page.locator('.read-comment-text', { hasText: 'Noch nicht fertig' })).toBeVisible();
    await expect(page.locator('#read-comment-body')).toHaveValue('');
  });

  test('Fortschritt von Hand speichern und Runde verlassen', async ({ page }) => {
    const fake = await installReadsFake(page);
    await page.goto('/app#/circle/reads/1');
    const pct = page.locator('#read-progress-pct');
    await pct.fill('45');
    await page.getByRole('button', { name: 'Fortschritt speichern' }).click();
    await expect(page.getByText('Fortschritt gespeichert.')).toBeVisible();
    await expect(page.locator('.read-member', { hasText: 'Tester' })).toContainText('45 %');

    // Der Ersteller kann die Runde nicht verlassen. Anna (Mitglied) schon.
    await expect(page.getByRole('button', { name: 'Runde verlassen' })).toHaveCount(0);
    fake.setViewer({ id: 2, username: 'anna', display_name: 'Anna' });
    await page.reload();
    await expect(page.locator('h1.section-title')).toHaveText('Dune');
    await page.getByRole('button', { name: 'Runde verlassen' }).click();
    await page.locator('.confirm-dialog .confirm-ok').click();
    await expect(page).toHaveURL(/#\/circle$/);
  });

  test('Buchseite: Einstieg nur bei anderen Nutzern im Kreis', async ({ page }) => {
    await installReadsFake(page);
    await page.goto('/app#/book/b1?teil=verwaltung');
    const entry = page.getByRole('button', { name: 'Gemeinsam lesen …' });
    await expect(entry).toBeVisible();
    await entry.click();
    const dialog = page.locator('#modal-body');
    await expect(dialog).toContainText('Titel, Autor, ISBN und Seiten kommen aus diesem Buch.');
    await dialog.getByRole('button', { name: 'Runde anlegen' }).click();
    await expect(page).toHaveURL(/#\/circle\/reads\/\d+$/);
  });
});
