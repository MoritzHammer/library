// Mobile camera ISBN barcode scanner using the native BarcodeDetector API
// with photo-scan and manual ISBN fallback for browsers without BarcodeDetector.

export function createScanner({ videoEl, statusEl, onDetected }) {
  let stream = null;
  let rafId = null;
  let running = false;
  let detector = null;

  const hasNativeDetector = typeof window !== 'undefined' && 'BarcodeDetector' in window;

  async function start() {
    stop();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      statusEl.textContent = 'Kamerazugriff erfordert HTTPS oder localhost. Du kannst die ISBN unten manuell eingeben.';
      return false;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      videoEl.srcObject = stream;
      await videoEl.play();
    } catch (err) {
      statusEl.textContent = 'Kamera konnte nicht gestartet werden (Berechtigung prüfen oder ISBN manuell eingeben).';
      return false;
    }

    if (!hasNativeDetector) {
      statusEl.textContent = 'Kamera aktiv, aber dieser Browser unterstützt keine native Barcode-Erkennung (BarcodeDetector). Bitte ISBN unten eintippen.';
      return true;
    }

    try {
      detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8'] });
    } catch {
      detector = new window.BarcodeDetector();
    }

    running = true;
    statusEl.textContent = 'Halte den ISBN-Barcode (978… / 979…) in den gelben Rahmen.';
    scanLoop();
    return true;
  }

  async function scanLoop() {
    if (!running || !detector || !videoEl) return;
    if (videoEl.readyState >= 2) {
      try {
        const codes = await detector.detect(videoEl);
        for (const c of codes) {
          const digits = String(c.rawValue || '').replace(/[^0-9Xx]/g, '');
          if (digits.length === 13 || digits.length === 10) {
            statusEl.textContent = `ISBN erkannt: ${digits}`;
            stop();
            onDetected(digits);
            return;
          }
        }
      } catch {
        // Ignore single-frame decode hiccups.
      }
    }
    rafId = window.setTimeout(() => {
      if (running) scanLoop();
    }, 240);
  }

  async function scanPhotoFile(file) {
    if (!hasNativeDetector) {
      statusEl.textContent = 'Foto-Barcode-Erkennung wird von diesem Browser nicht unterstützt. Bitte ISBN direkt eingeben.';
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8'] });
      const codes = await det.detect(bitmap);
      bitmap.close();
      const hit = codes.find((c) => {
        const d = String(c.rawValue || '').replace(/[^0-9Xx]/g, '');
        return d.length === 13 || d.length === 10;
      });
      if (hit) {
        const digits = String(hit.rawValue).replace(/[^0-9Xx]/g, '');
        statusEl.textContent = `ISBN aus Foto erkannt: ${digits}`;
        onDetected(digits);
      } else {
        statusEl.textContent = 'Kein ISBN-Barcode im Foto gefunden. Bitte schärfer fotografieren oder ISBN eingeben.';
      }
    } catch {
      statusEl.textContent = 'Das Foto konnte nicht ausgewertet werden.';
    }
  }

  function stop() {
    running = false;
    if (rafId !== null) {
      window.clearTimeout(rafId);
      rafId = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
  }

  return { start, stop, scanPhotoFile, hasNativeDetector };
}
