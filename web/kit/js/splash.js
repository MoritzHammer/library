// Startbild für das iPhone: iOS zeigt sonst beim Öffnen vom Home-Bildschirm eine leere Fläche. Es verlangt für jede
// Bildschirmgröße ein eigenes Bild, darum entsteht es hier passend zum Gerät. Android baut seines aus dem Manifest.
function draw(width, height, scale, icon, color) {
  const canvas = Object.assign(document.createElement('canvas'), { width: width * scale, height: height * scale });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const size = Math.min(width, height) * 0.28 * scale;
  ctx.drawImage(icon, (canvas.width - size) / 2, (canvas.height - size) / 2, size, size);
  return canvas.toDataURL('image/png');
}

/** Läuft in initShell(). iOS liest das Bild, wenn die App zum Home-Bildschirm kommt. */
export async function initSplash() {
  // navigator.standalone gibt es nur bei Apple. true heißt, die App liegt schon auf dem Home-Bildschirm.
  if (navigator.standalone !== false || !navigator.maxTouchPoints) return;
  const source = document.querySelector('link[rel="apple-touch-icon"]')?.href;
  if (!source) return;
  try {
    const icon = Object.assign(new Image(), { src: source });
    await icon.decode();
    const [short, long] = [screen.width, screen.height].sort((a, b) => a - b);
    const scale = devicePixelRatio;
    const color = getComputedStyle(document.documentElement).getPropertyValue('--paper');
    for (const [width, height, turn] of [[short, long, 'portrait'], [long, short, 'landscape']]) {
      const link = Object.assign(document.createElement('link'), { rel: 'apple-touch-startup-image', href: draw(width, height, scale, icon, color) });
      link.media = `(device-width: ${short}px) and (device-height: ${long}px) and (-webkit-device-pixel-ratio: ${scale}) and (orientation: ${turn})`;
      document.head.append(link);
    }
  } catch (err) {
    console.warn('Startbild:', err);
  }
}
