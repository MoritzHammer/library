import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// T83/T84: Schaltflächen für EPUB-Dateien auf der Detailseite (nur Eigentümer) und Einstellungen.

const FILE = {
  id: 'f1', format: 'epub', original_name: 'buch.epub', file_size: 2048,
  uploaded_at: '2026-01-01T10:00:00Z', has_original: true, metadata_written_at: null, repaired_at: null,
};

function bookWith(o = {}) {
  return {
    id: 'b1', title: 'Buch mit Datei', subtitle: null, authors: ['Autorin Test'], isbn13: null,
    page_count: 300, published_date: '2024-01-01', language: 'de', series: null, series_index: null,
    has_cover: false, cover_version: 1, genres: [], formats: ['epub'], files: [FILE],
    shelf_ids: [], tags: [], status: 'unread', ownership: 'digital', rating: null, current_page: null,
    added_at: '2025-05-15', created_at: '2025-05-15T10:00:00Z', is_private: false,
    wishlist_rank: null, read_count: 0, is_shared: false, is_mine: true, reading_time: null,
    ...o,
  };
}

async function openDetail(page, book) {
  await mockApi(page, { unknown: [] });
  await page.route('**/api/books', (route) => route.fulfill({ json: [book] }));
  await page.route(`**/api/books/${book.id}`, (route) => route.fulfill({ json: book }));
  await page.goto(`/app#/book/${book.id}?teil=verwaltung`);
  await expect(page.locator('#detail-files-list')).toBeVisible();
}

test('Eigentümer sieht Schreiben, Prüfen und Original-Knopf für EPUB', async ({ page }) => {
  await openDetail(page, bookWith());
  await expect(page.locator('[data-write-meta="f1"]')).toHaveText('In Datei schreiben');
  await expect(page.locator('[data-repair-check="f1"]')).toHaveText('Prüfen');
  await expect(page.locator('[data-restore-orig="f1"]')).toHaveText('Original wiederherstellen');
});

test('Fremde Bücher zeigen die Schreib-Knöpfe nicht', async ({ page }) => {
  await openDetail(page, bookWith({ is_mine: false }));
  await expect(page.locator('#detail-files-list')).toBeVisible();
  await expect(page.locator('[data-write-meta]')).toHaveCount(0);
  await expect(page.locator('[data-repair-check]')).toHaveCount(0);
});

test('Prüfbericht zeigt Befunde und bietet Reparieren nur bei behebbaren Problemen an', async ({ page }) => {
  await openDetail(page, bookWith());
  await page.route('**/api/books/b1/files/f1/repair-check', (route) => route.fulfill({
    json: {
      issues: [
        { kind: 'Sprach-Tag', file: 'OEBPS/content.opf', detail: 'Sprach-Tag fehlt. Er wird auf den Bibliothekswert „de“ gesetzt.', fixed: true },
        { kind: 'Interner Link', file: 'OEBPS/c1.xhtml', detail: 'Link „nix.xhtml“ führt ins Leere und lässt sich nicht eindeutig zuordnen.', fixed: false },
      ],
      fixable: 1, unfixable: 1,
    },
  }));
  await page.locator('[data-repair-check="f1"]').click();
  const report = page.locator('.file-repair-report');
  await expect(report).toContainText('1 Problem behebbar, 1 nicht automatisch behebbar');
  await expect(report).toContainText('Nicht automatisch behebbar');
  await expect(page.locator('[data-repair-apply="f1"]')).toHaveText('Reparieren');
});

test('Prüfbericht ohne behebbare Befunde hat keinen Reparieren-Knopf', async ({ page }) => {
  await openDetail(page, bookWith());
  await page.route('**/api/books/b1/files/f1/repair-check', (route) => route.fulfill({
    json: { issues: [], fixable: 0, unfixable: 0 },
  }));
  await page.locator('[data-repair-check="f1"]').click();
  await expect(page.locator('.file-repair-report')).toContainText('Keine Probleme gefunden.');
  await expect(page.locator('[data-repair-apply]')).toHaveCount(0);
});

test('Einstellung für EPUB-Schreiben ist standardmäßig aus und wird gespeichert', async ({ page }) => {
  await mockApi(page, { unknown: [] });
  const bodies = [];
  await page.route('**/api/me/settings', (route) => {
    bodies.push(route.request().postDataJSON());
    route.fulfill({ json: { username: 'moritz' } });
  });
  await page.goto('/app#/settings/bibliothek?sec=sec-epub');
  const write = page.locator('#set-write-meta');
  const repair = page.locator('#set-repair-import');
  await expect(write).toBeVisible();
  await expect(write).not.toBeChecked();
  await expect(repair).not.toBeChecked();
  await write.check();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toEqual({ write_metadata_to_file: true });
});
