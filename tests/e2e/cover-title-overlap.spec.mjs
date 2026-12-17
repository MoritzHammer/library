import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

// T79: Titel und Autor auf Platzhalter-Covern überlappen nie, bei allen Größen und Stilen.

const STYLES = ['typografisch', 'bauhaus', 'constructivist', 'memphis', 'clothbound', 'poster', 'aurora', 'vista', 'marbled', 'paperback'];
const WIDTHS = [84, 125, 176, 240];
const TITLES = {
  5: 'Dune',
  30: 'Der große Ozean der stillen Wörter',
  60: 'Die Geschichte von allem, was zwischen Hafenkränen und Nebelschwaden verloren ging',
  120: 'Ein sehr langer Titel mit vielen Wörtern, der auf einem schmalen Cover in mehreren Zeilen umbrechen muss, bis er vollständig abgeschnitten wird, um den Rest zu schützen und Lesbarkeit zu sichern, Anhang',
};
const AUTHOR = 'Maximilian Verlangenschwanz-Hochgebirge';

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Titel überlappt den Autor nicht (Stile, Größen, Titellängen)', async ({ page }) => {
  await page.goto('/app#/');
  const results = await page.evaluate(async ({ STYLES, WIDTHS, TITLES, AUTHOR }) => {
    const mod = await import('/js/cover-placeholders.js');
    const out = [];
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:0;top:0;';
    document.body.appendChild(host);
    for (const style of STYLES) for (const w of WIDTHS) for (const [len, title] of Object.entries(TITLES)) {
      const frame = document.createElement('div');
      frame.className = 'book-cover-frame';
      frame.style.cssText = `width:${w}px;aspect-ratio:2/3;position:relative;`;
      frame.innerHTML = mod.coverPlaceholderHtml({ style, id: `b${len}${w}`, title, author: AUTHOR });
      host.appendChild(frame);
      const t = frame.querySelector('.cover-fallback-title, .cover-ph-title');
      const a = frame.querySelector('.cover-fallback-author, .cover-ph-author');
      const fr = frame.getBoundingClientRect();
      const tr = t.getBoundingClientRect();
      const ar = a.getBoundingClientRect();
      const overlap = tr.bottom > ar.top + 0.5 && ar.bottom > tr.top + 0.5;
      const outside = ar.bottom > fr.bottom + 0.5 || ar.top < fr.top - 0.5;
      // Bei Covern bis 130 px blendet style.css das Titel-Etikett bewusst aus (Titel steht daneben).
      const hidden = t.getClientRects().length > 0 && tr.height < 16;
      out.push({ style, w, len, overlap, outside, hidden });
      frame.remove();
    }
    host.remove();
    return out;
  }, { STYLES, WIDTHS, TITLES, AUTHOR });
  const bad = results.filter((r) => r.overlap || r.outside || r.hidden);
  const summary = bad.map((r) => `${r.style}/${r.w}/${r.len}/${r.overlap ? 'O' : ''}${r.outside ? 'X' : ''}${r.hidden ? 'H' : ''}`);
  expect(summary, 'Überlappung, Autor außerhalb oder Titel nicht sichtbar').toEqual([]);
});
