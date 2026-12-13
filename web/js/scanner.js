// Mobile camera ISBN barcode scanner using the native BarcodeDetector API
// with local pure-JS EAN-13 software decoder fallback, continuous multi-ISBN
// batch scanning, photo-scan, and manual fallback.

import { decodeEan13FromImageData, decodeAllEan13FromImageData } from './vendor/ean13-decoder.js';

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

async function loadImageSource(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to HTMLImageElement fallback.
    }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export function createScanner({ videoEl, statusEl, reticleEl = null, continuous = false, cooldownMs = 3500, onDetected }) {
  let stream = null;
  let rafId = null;
  let running = false;
  let detector = null;
  let isContinuous = Boolean(continuous);
  let startToken = 0;
  let hiddenCanvas = null;
  let hiddenCtx = null;
  const seenAt = new Map();

  const hasNativeDetector = typeof window !== 'undefined' && 'BarcodeDetector' in window;
  let useNative = hasNativeDetector;

  function ensureCanvas(targetWidth, targetHeight) {
    if (!hiddenCanvas) {
      hiddenCanvas = document.createElement('canvas');
      hiddenCanvas.hidden = true;
      hiddenCtx = hiddenCanvas.getContext('2d', { willReadFrequently: true }) || hiddenCanvas.getContext('2d');
    }
    if (hiddenCanvas.width !== targetWidth) hiddenCanvas.width = targetWidth;
    if (hiddenCanvas.height !== targetHeight) hiddenCanvas.height = targetHeight;
    return hiddenCtx;
  }

  function decodeVideoFrame(video) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const maxW = 720;
    const scale = vw > maxW ? maxW / vw : 1;
    const w = Math.max(1, Math.round(vw * scale));
    const h = Math.max(1, Math.round(vh * scale));
    const ctx = ensureCanvas(w, h);
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    return decodeEan13FromImageData(imgData, { isbnOnly: true });
  }

  function decodeImageWithSoftware(source, srcWidth, srcHeight) {
    if (!srcWidth || !srcHeight) return [];
    const maxDim = 1600;
    const largest = Math.max(srcWidth, srcHeight);
    const scale = largest > maxDim ? maxDim / largest : 1;
    const w = Math.max(1, Math.round(srcWidth * scale));
    const h = Math.max(1, Math.round(srcHeight * scale));
    const ctx = ensureCanvas(w, h);
    if (!ctx) return [];
    ctx.drawImage(source, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    return decodeAllEan13FromImageData(imgData, { thorough: true, isbnOnly: true });
  }

  function idleStatusText() {
    if (!useNative) {
      return isContinuous
        ? 'Kamera aktiv (Software-Decoder) · Serien-Scan: Mehrere ISBNs nacheinander vor die Kamera halten.'
        : 'Kamera aktiv (Software-Decoder) · ISBN-Barcode (978… / 979…) in den Rahmen halten.';
    }
    return isContinuous
      ? 'Serien-Scan aktiv: Mehrere ISBNs nacheinander vor die Kamera halten.'
      : 'ISBN-Barcode (978… / 979…) in den Rahmen halten.';
  }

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
      statusEl.textContent = idleStatusText();
    }
  }

  async function resolveNativeDetector() {
    if (!hasNativeDetector) return null;
    try {
      if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
        const formats = await window.BarcodeDetector.getSupportedFormats();
        if (Array.isArray(formats) && !formats.includes('ean_13')) {
          return null;
        }
      }
      try {
        return new window.BarcodeDetector({ formats: ['ean_13', 'ean_8'] });
      } catch {
        return new window.BarcodeDetector();
      }
    } catch {
      return null;
    }
  }

  async function start() {
    stop();
    const seq = ++startToken;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      statusEl.textContent = 'Kamerazugriff erfordert HTTPS oder localhost. Du kannst die ISBN unten manuell eingeben.';
      return false;
    }
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (seq !== startToken) {
        for (const track of nextStream.getTracks()) track.stop();
        return false;
      }
      stream = nextStream;
      videoEl.srcObject = stream;
      await videoEl.play();
      if (seq !== startToken) return false;
    } catch {
      if (seq === startToken) {
        statusEl.textContent = 'Kamera konnte nicht gestartet werden (Berechtigung prüfen oder ISBN manuell eingeben).';
      }
      return false;
    }

    detector = await resolveNativeDetector();
    if (seq !== startToken) return false;
    useNative = Boolean(detector);

    running = true;
    statusEl.textContent = idleStatusText();
    scanLoop();
    return true;
  }

  async function scanLoop() {
    if (!running || !videoEl) return;
    if (videoEl.readyState >= 2) {
      try {
        let rawHits = [];
        if (useNative && detector) {
          const codes = await detector.detect(videoEl);
          rawHits = codes.map((c) => String(c.rawValue || '').replace(/[^0-9Xx]/g, '').toUpperCase());
        } else {
          const decoded = decodeVideoFrame(videoEl);
          if (decoded) rawHits = [decoded];
        }

        const now = Date.now();
        for (const digits of rawHits) {
          if (!isBookIsbn(digits)) continue;
          if (isContinuous) {
            const last = seenAt.get(digits) || 0;
            if (now - last < cooldownMs) continue;
            seenAt.set(digits, now);
            flashHit();
            statusEl.textContent = `Erkannt${useNative ? '' : ' (Software-Decoder)'}: ${digits} · Nächstes Buch vor die Kamera halten …`;
            onDetected(digits);
          } else {
            flashHit();
            statusEl.textContent = `ISBN erkannt${useNative ? '' : ' (Software-Decoder)'}: ${digits}`;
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
    }, useNative ? 240 : 220);
  }

  async function scanPhotoFile(file) {
    let loaded = null;
    try {
      const nativeDet = detector || (await resolveNativeDetector());
      let usedSoftware = !nativeDet;
      if (statusEl) {
        statusEl.textContent = usedSoftware
          ? 'Foto wird ausgewertet (Software-Decoder) …'
          : 'Foto wird ausgewertet …';
      }

      loaded = await loadImageSource(file);
      let rawHits = [];

      if (nativeDet) {
        try {
          const codes = await nativeDet.detect(loaded.source);
          rawHits = codes.map((c) => String(c.rawValue || '').replace(/[^0-9Xx]/g, '').toUpperCase());
        } catch {
          usedSoftware = true;
          rawHits = decodeImageWithSoftware(loaded.source, loaded.width, loaded.height);
        }
      } else {
        rawHits = decodeImageWithSoftware(loaded.source, loaded.width, loaded.height);
      }

      const unique = [...new Set(rawHits.filter(isBookIsbn))];
      if (unique.length) {
        flashHit();
        statusEl.textContent = `ISBN aus Foto erkannt${usedSoftware ? ' (Software-Decoder)' : ''}: ${unique.join(', ')}`;
        for (const digits of unique) onDetected(digits);
      } else {
        statusEl.textContent = `Kein ISBN-Barcode im Foto gefunden${usedSoftware ? ' (Software-Decoder)' : ''}. Bitte schärfer fotografieren oder ISBN eingeben.`;
      }
    } catch {
      statusEl.textContent = 'Das Foto konnte nicht ausgewertet werden.';
    } finally {
      loaded?.cleanup?.();
    }
  }

  function stop() {
    startToken += 1;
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

  return {
    start,
    stop,
    scanPhotoFile,
    scanImageFile: scanPhotoFile,
    setContinuous,
    hasNativeDetector,
  };
}
