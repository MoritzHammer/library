// Öffentlicher Link für Bücher und Zitate: teilen, QR-Code anzeigen, widerrufen.

import { $, closeModal, confirmDialog, esc, openModal, promptDialog, toast } from './ui.js';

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
    await promptDialog({
      title: 'Link kopieren',
      label: 'Freigabe-Link',
      defaultValue: url,
      confirmLabel: 'Schließen',
      cancelLabel: '',
      readOnly: true,
    });
  }
}

/** QR-Code, Adresse, optionale Gültigkeit und Widerruf. `hint` sagt, was auf der Seite steht. */
export function openShareDialog({ heading, path, title, alt, hint = '', expiresAt = null, setExpiry = null, revoke, onRevoked }) {
  const url = new URL(path, location.origin).href;
  const fmtExpiry = (iso) => {
    if (!iso) return 'Unbegrenzt gültig (bis zum Widerruf)';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return `Gültig bis ${iso}`;
    return `Gültig bis ${d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`;
  };
  let curExpiry = expiresAt;
  openModal(heading, (body) => {
    body.innerHTML = `
      <div class="share-qr-modal">
        ${hint ? `<p class="body-copy">${esc(hint)}</p>` : ''}
        <img class="share-qr-img" src="${esc(path)}/qr.svg" width="320" height="320" alt="${esc(alt)}" decoding="async" />
        <p class="meta-label share-qr-url">${esc(url)}</p>
        <p class="meta-label" id="share-expiry-status">${esc(fmtExpiry(curExpiry))}</p>
        ${setExpiry ? `
          <div class="field" style="margin-top:8px;">
            <label for="share-expiry-sel">Gültigkeit ändern</label>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
              <select id="share-expiry-sel" class="select" style="flex:1 1 160px;">
                <option value="0"${!curExpiry ? ' selected' : ''}>Unbegrenzt</option>
                <option value="7">7 Tage ab jetzt</option>
                <option value="30">30 Tage ab jetzt</option>
                <option value="90">90 Tage ab jetzt</option>
              </select>
              <button type="button" class="btn btn--outline btn--sm" id="btn-share-expiry-save">Übernehmen</button>
            </div>
          </div>` : ''}
        <div class="form-actions">
          <button type="button" class="btn btn--primary btn--sm" id="btn-share-link" title="Link verschicken oder kopieren">Link teilen</button>
          <a class="btn btn--outline btn--sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Seite öffnen <span aria-hidden="true">↗</span></a>
          <button type="button" class="btn btn--danger btn--sm" id="btn-share-revoke" title="Link und QR-Code ungültig machen">Freigabe widerrufen</button>
        </div>
      </div>`;
    $('#btn-share-link', body).addEventListener('click', () => shareLink(path, title));
    $('#btn-share-expiry-save', body)?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const days = Number($('#share-expiry-sel', body).value);
      btn.disabled = true;
      try {
        const res = await setExpiry(days);
        curExpiry = res?.expires_at || null;
        const st = $('#share-expiry-status', body);
        if (st) st.textContent = fmtExpiry(curExpiry);
        toast(days === 0 ? 'Link ist jetzt unbegrenzt gültig.' : `Link läuft in ${days} Tagen ab.`, 'ok');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
    $('#btn-share-revoke', body).addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Freigabe widerrufen',
        message: 'Der Link und der QR-Code funktionieren danach nicht mehr.',
        confirmLabel: 'Freigabe widerrufen',
        danger: true,
      });
      if (!ok) return;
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
