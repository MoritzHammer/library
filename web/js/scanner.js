// Mobile camera ISBN barcode scanner using the native BarcodeDetector API
// with continuous multi-ISBN batch scanning, photo-scan, and manual fallback.

function isBookIsbn(digits) {
  if (digits.length === 13) return digits.startsWith('978') || digits.startsWith('979');
  return digits.length === 10;
}

function playScanBeep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.075);
    osc.onended = () => ctx.close().catch(() => {});
  } catch {
    // Ignore audio autoplay blocks.
  }
}

export function createScanner({ videoEl, statusEl, reticleEl = null, continuous = false, cooldownMs = 3500, onDetected }) {
  let stream = null;
  let rafId = null;
  let running = false;
  let detector = null;
  let isContinuous = Boolean(continuous);
  const seenAt = new Map();

  const hasNativeDetector = typeof window !== 'undefined' && 'BarcodeDetector' in window;

  function flashHit() {
    try { navigator.vibrate?.(55); } catch {}
    playScanBeep();
    if (reticleEl) {
      reticleEl.classList.add('scanner-reticle--hit');
      window.setTimeout(() => reticleEl.classList.remove('scanner-reticle--hit'), 380);
    }
  }

  function setContinuous(next) {
    isContinuous = Boolean(next);
    if (running && statusEl) {
      statusEl.textContent = isContinuous
        ? 'Serien-Scan aktiv: Mehrere ISBNs nacheinander vor die Kamera halten.'
        : 'ISBN-Barcode (978… / 979…) in den Rahmen halten.';
    }
  }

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
    } catch {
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
    statusEl.textContent = isContinuous
      ? 'Serien-Scan aktiv: Mehrere ISBNs nacheinander vor die Kamera halten.'
      : 'ISBN-Barcode (978… / 979…) in den Rahmen halten.';
    scanLoop();
    return true;
  }

  async function scanLoop() {
    if (!running || !detector || !videoEl) return;
    if (videoEl.readyState >= 2) {
      try {
        const codes = await detector.detect(videoEl);
        const now = Date.now();
        for (const c of codes) {
          const digits = String(c.rawValue || '').replace(/[^0-9Xx]/g, '').toUpperCase();
          if (!isBookIsbn(digits)) continue;
          if (isContinuous) {
            const last = seenAt.get(digits) || 0;
            if (now - last < cooldownMs) continue;
            seenAt.set(digits, now);
            flashHit();
            statusEl.textContent = `Erkannt: ${digits} · Nächstes Buch vor die Kamera halten …`;
            onDetected(digits);
          } else {
            flashHit();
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
      const hits = codes
        .map((c) => String(c.rawValue || '').replace(/[^0-9Xx]/g, '').toUpperCase())
        .filter(isBookIsbn);
      const unique = [...new Set(hits)];
      if (unique.length) {
        statusEl.textContent = `ISBN aus Foto erkannt: ${unique.join(', ')}`;
        for (const digits of unique) onDetected(digits);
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

  return { start, stop, scanPhotoFile, setContinuous, hasNativeDetector };
}
