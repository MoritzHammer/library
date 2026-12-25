import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.pageErrors = [];
  page.on('pageerror', (err) => testInfo.pageErrors.push(err.message));
  await mockApi(page);
});

test.afterEach(async ({}, testInfo) => {
  expect(testInfo.pageErrors, 'keine JS-Fehler im Browser').toEqual([]);
});

test.describe('Buchrücken-Ansicht', () => {
  test('Desktop: Umschalten Cover / Buchrücken in Seitenleiste, Bretter verschieben und Ungelesen aufklappen', async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), 'Desktop-Seitenleiste');
    await page.goto('/app#/');

    // Standard ist Cover-Ansicht.
    await expect(page.locator('[data-sb-display="cover"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-sb-display="spines"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.spine-boards')).toHaveCount(0);

    // Platzhalter-Stil setzen und auf Buchrücken umschalten.
    await page.evaluate(() => {
      localStorage.setItem('bib_cover_prefs', JSON.stringify({ placeholderStyle: 'bauhaus' }));
    });
    await page.reload();
    await page.locator('[data-sb-display="spines"]').click();

    await expect(page.locator('[data-sb-display="spines"]')).toHaveAttribute('aria-pressed', 'true');
    const boards = page.locator('.spine-board');
    await expect(boards.first()).toBeVisible();

    // Deko-Schalter (Gemütlich vs. Puristisch) funktioniert.
    const decoToggle = page.locator('[data-spine-deco]');
    await expect(decoToggle).toHaveAttribute('aria-pressed', 'true');
    await decoToggle.click();
    await expect(decoToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.spine-plant')).toHaveCount(0);
    await decoToggle.click();
    await expect(decoToggle).toHaveAttribute('aria-pressed', 'true');

    // Alle Buchrücken nutzen den gewählten Platzhalter-Stil und variieren in Breite/Höhe.
    const firstSpine = page.locator('.spine-book').first();
    await expect(firstSpine).toHaveClass(/spine-book--bauhaus/);
    const styleAttr = await firstSpine.getAttribute('style');
    expect(styleAttr).toMatch(/--spine-h:\s*0\.\d+/);
    expect(styleAttr).toMatch(/--spine-w:\s*\d+px/);

    // Ungelesen ist standardmäßig eingeklappt und lässt sich aufklappen.
    const unreadBoard = page.locator('.spine-board[data-board-id="unread"]');
    if (await unreadBoard.count()) {
      const toggle = unreadBoard.locator('[data-spine-toggle-unread]');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(unreadBoard.locator('.spine-unread-body')).toBeHidden();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(unreadBoard.locator('.spine-unread-body')).toBeVisible();
    }

    // Erstes und zweites Brett vertikal tauschen und über Reload prüfen.
    const count = await boards.count();
    if (count >= 2) {
      const firstId = await boards.nth(0).getAttribute('data-board-id');
      const secondId = await boards.nth(1).getAttribute('data-board-id');
      await boards.nth(0).locator('[data-spine-move="down"]').click();
      await expect(boards.nth(0)).toHaveAttribute('data-board-id', secondId);
      await expect(boards.nth(1)).toHaveAttribute('data-board-id', firstId);

      await page.reload();
      await expect(page.locator('.spine-board').nth(0)).toHaveAttribute('data-board-id', secondId);
    }
  });

  test('Mobil: Direkter Umschalter in der Leiste, kein horizontaler Überlauf, 44px Touch-Targets', async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), 'Mobile-Layout');
    await page.goto('/app#/');

    const mobToggle = page.locator('.mobile-display-toggle [data-display-mode="spines"]');
    await expect(mobToggle).toBeVisible();
    await mobToggle.click();

    await expect(page.locator('.spine-boards')).toBeVisible();
    await expect(page.locator('.spine-book').first()).toBeVisible();

    const metrics = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
      const moveBtn = document.querySelector('.spine-move-btn');
      const rect = moveBtn ? moveBtn.getBoundingClientRect() : null;
      const wrappedRows = Array.from(document.querySelectorAll('.spine-row')).filter((row) => {
        const bottoms = Array.from(row.querySelectorAll(':scope > .spine-book:not(.is-stacked)'))
          .map((b) => Math.round(b.getBoundingClientRect().bottom));
        return bottoms.length > 1 && Math.max(...bottoms) - Math.min(...bottoms) > 4;
      }).length;
      return {
        docOverflow,
        wrappedRows,
        btnWidth: rect ? rect.width : 0,
        btnHeight: rect ? rect.height : 0,
      };
    });
    expect(metrics.docOverflow).toBe(false);
    expect(metrics.wrappedRows).toBe(0);
    if (metrics.btnWidth > 0) {
      expect(metrics.btnWidth).toBeGreaterThanOrEqual(44);
      expect(metrics.btnHeight).toBeGreaterThanOrEqual(44);
    }
  });
});
