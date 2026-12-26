// Einmalige Einrichtung beim Start: Ersatz für fehlende Cover und das öffentliche Menü.
import { html, render } from '/kit/js/dom.js';
import { $, coverFallbackHtml } from './ui.js';

export function initImageFallback() {
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.classList.contains('book-cover-img')) {
      // Platzhalter gemäß Cover-Einstellungen (T71); das Typografie-Cover bleibt der Standard.
      const tpl = document.createElement('template');
      render(tpl, html`${coverFallbackHtml({
        id: img.dataset.bookId || '',
        title: img.dataset.title || img.alt.replace(/^Cover von\s+/i, '') || 'Buch',
        author: img.dataset.author || 'Ohne Autor',
        accent: img.dataset.accent || 'ink',
      })}`);
      img.replaceWith(tpl.content);
    } else if (img.closest('.cover-option')) {
      // Remove broken external cover preview options from the cover picker grid.
      img.closest('.cover-option').remove();
    } else if (img.classList.contains('result-thumb')) {
      const fb = document.createElement('div');
      fb.className = 'result-thumb result-thumb--letter';
      fb.textContent = (img.alt || '?').trim().slice(0, 1).toUpperCase() || '?';
      img.replaceWith(fb);
    }
  }, true);
}

// Mobiles Menü der öffentlichen Seite (#mobile-menu). In der App übernimmt die Seitenleiste.
export function wirePublicMenu() {
  // Ein einziger Schalter öffnet und schließt das Mobilmenü (T29). Die
  // Beschriftung folgt dem Zustand; Escape schließt und gibt den Fokus zurück.
  const menuBtn = $('#menu-btn');
  const syncMenuBtn = () => {
    const open = !$('#mobile-menu').hidden;
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
    menuBtn.title = open ? 'Menü schließen' : 'Menü öffnen';
  };
  new MutationObserver(syncMenuBtn).observe($('#mobile-menu'), { attributes: true, attributeFilter: ['hidden'] });

  menuBtn.addEventListener('click', () => {
    const mm = $('#mobile-menu');
    mm.hidden = !mm.hidden;
    syncMenuBtn();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const mm = $('#mobile-menu');
    if (mm.hidden) return;
    mm.hidden = true;
    syncMenuBtn();
    menuBtn.focus();
  });

}

export { mountDemoBanner } from './demo-banner.js';
