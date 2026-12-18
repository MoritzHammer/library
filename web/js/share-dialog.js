// Öffentlicher Link für Bücher und Zitate: teilen, QR-Code anzeigen, widerrufen.

import { $, closeModal, esc, openModal, toast } from './ui.js';

/** Teilen-Dialog des Geräts, sonst Zwischenablage. */
export async function shareLink(path, title) {
  const url = new URL(path, location.origin).href;
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link kopiert', 'ok');
  } catch {
    window.prompt('Link zum Kopieren:', url);
  }
}

/** QR-Code, Adresse und Widerruf. `hint` sagt, was auf der Seite steht. */
export function openShareDialog({ heading, path, title, alt, hint = '', revoke, onRevoked }) {
  const url = new URL(path, location.origin).href;
  openModal(heading, (body) => {
    body.innerHTML = `
      <div class="share-qr-modal">
        ${hint ? `<p class="body-copy">${esc(hint)}</p>` : ''}
        <img class="share-qr-img" src="${esc(path)}/qr.svg" width="320" height="320" alt="${esc(alt)}" decoding="async" />
        <p class="meta-label share-qr-url">${esc(url)}</p>
        <div class="form-actions">
          <button type="button" class="btn btn--primary btn--sm" id="btn-share-link" title="Link verschicken oder kopieren">Link teilen</button>
          <a class="btn btn--outline btn--sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Seite öffnen <span aria-hidden="true">↗</span></a>
          <button type="button" class="btn btn--danger btn--sm" id="btn-share-revoke" title="Link und QR-Code ungültig machen">Freigabe widerrufen</button>
        </div>
      </div>`;
    $('#btn-share-link', body).addEventListener('click', () => shareLink(path, title));
    $('#btn-share-revoke', body).addEventListener('click', async () => {
      if (!confirm('Freigabe widerrufen? Der Link und der QR-Code funktionieren danach nicht mehr.')) return;
      try {
        await revoke();
        closeModal();
        toast('Freigabe widerrufen.', 'ok');
        onRevoked?.();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });
}
