// Pure ES-Module EAN-13 / ISBN-13 (978/979) barcode decoder from Canvas ImageData.
// Zero external dependencies. Performs scanline luminance extraction (horizontal,
// tilted, and vertical), adaptive local + Otsu binarization, run-length encoding,
// guard matching (101 / 01010 / 101), L/G/R pattern scoring, and check-digit validation.

const L_PATTERNS = [
  [3, 2, 1, 1], // 0
  [2, 2, 2, 1], // 1
  [2, 1, 2, 2], // 2
  [1, 4, 1, 1], // 3
  [1, 1, 3, 2], // 4
  [1, 2, 3, 1], // 5
  [1, 1, 1, 4], // 6
  [1, 3, 1, 2], // 7
  [1, 2, 1, 3], // 8
  [3, 1, 1, 2], // 9
];

// G-patterns are the reverse of L-patterns (and R-patterns share L-widths with inverted polarity).
const G_PATTERNS = L_PATTERNS.map((p) => [p[3], p[2], p[1], p[0]]);

// Combined left-hand table: indices 0..9 = L, indices 10..19 = G.
const LG_PATTERNS = [
  ...L_PATTERNS.map((w, d) => ({ digit: d, parity: 'L', w, e0: w[0] + w[1], e1: w[1] + w[2] })),
  ...G_PATTERNS.map((w, d) => ({ digit: d, parity: 'G', w, e0: w[0] + w[1], e1: w[1] + w[2] })),
];

const R_PATTERNS = L_PATTERNS.map((w, d) => ({
  digit: d,
  parity: 'R',
  w,
  e0: w[0] + w[1],
  e1: w[1] + w[2],
}));

const PARITY_TO_FIRST_DIGIT = new Map([
  ['LLLLLL', 0],
  ['LLGLGG', 1],
  ['LLGGLG', 2],
  ['LLGGGL', 3],
  ['LGLLGG', 4],
  ['LGGLLG', 5],
  ['LGGGLL', 6],
  ['LGLGLG', 7],
  ['LGLGGL', 8],
  ['LGGLGL', 9],
]);

export function validateEan13(digits) {
  if (typeof digits !== 'string' || !/^\d{13}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const n = digits.charCodeAt(i) - 48;
    sum += (i & 1) === 0 ? n : n * 3;
  }
  const expected = (10 - (sum % 10)) % 10;
  return expected === digits.charCodeAt(12) - 48;
}

export function isBookIsbn13(digits) {
  return (
    typeof digits === 'string' &&
    digits.length === 13 &&
    (digits.startsWith('978') || digits.startsWith('979')) &&
    validateEan13(digits)
  );
}

function matchDigit(r0, r1, r2, r3, table) {
  const sum = r0 + r1 + r2 + r3;
  if (sum < 4) return null;
  const scale = 7 / sum;
  const n0 = r0 * scale;
  const n1 = r1 * scale;
  const n2 = r2 * scale;
  const n3 = r3 * scale;
  const e0 = (r0 + r1) * scale;
  const e1 = (r1 + r2) * scale;

  let best = null;
  let second = null;
  let bestErr = Infinity;
  let secondErr = Infinity;

  for (let i = 0; i < table.length; i += 1) {
    const pat = table[i];
    const w = pat.w;
    // Weight edge-to-edge sums (e0, e1) more heavily because uniform bar expansion/erosion cancels out.
    const l1 =
      Math.abs(n0 - w[0]) +
      Math.abs(n1 - w[1]) +
      Math.abs(n2 - w[2]) +
      Math.abs(n3 - w[3]);
    const edgeErr = Math.abs(e0 - pat.e0) + Math.abs(e1 - pat.e1);
    const err = 0.5 * l1 + edgeErr;

    if (err < bestErr) {
      secondErr = bestErr;
      second = best;
      bestErr = err;
      best = pat;
    } else if (err < secondErr) {
      secondErr = err;
      second = pat;
    }
  }

  if (!best || bestErr > 1.65) return null;
  return { best, bestErr, second, secondErr };
}

function guardMatches(runs, startIdx, count, refModule) {
  let sum = 0;
  for (let k = 0; k < count; k += 1) sum += runs[startIdx + k];
  const m = sum / count;
  if (m < 0.9) return 0;
  const minW = m * 0.38;
  const maxW = m * 1.80;
  for (let k = 0; k < count; k += 1) {
    const w = runs[startIdx + k];
    if (w < minW || w > maxW) return 0;
  }
  if (refModule > 0) {
    const ratio = m / refModule;
    if (ratio < 0.50 || ratio > 2.0) return 0;
  }
  return m;
}

function tryAssembleCandidate(leftMatches, rightMatches, avgErr) {
  const digits = new Array(13);
  let parity = '';
  for (let d = 0; d < 6; d += 1) {
    const m = leftMatches[d];
    parity += m.parity;
    digits[d + 1] = m.digit;
  }
  const first = PARITY_TO_FIRST_DIGIT.get(parity);
  if (first === undefined) return null;
  digits[0] = first;
  for (let d = 0; d < 6; d += 1) {
    digits[7 + d] = rightMatches[d].digit;
  }
  const code = digits.join('');
  if (!validateEan13(code)) return null;
  return { code, parity, avgErr };
}

function decodeRuns(runs, firstDark, isbnOnly) {
  const numRuns = runs.length;
  if (numRuns < 59) return null;

  let bestResult = null;

  for (let i = 0; i <= numRuns - 59; i += 1) {
    // Run i must be dark (left guard starts with bar '1').
    const isDark = ((i & 1) === 0) ? firstDark : !firstDark;
    if (!isDark) continue;

    // Left guard: 3 runs (101)
    const mStart = guardMatches(runs, i, 3, 0);
    if (!mStart) continue;

    // Left quiet zone check (when preceded by a light run)
    if (i > 0 && runs[i - 1] < mStart * 1.4) continue;

    // Center guard at i + 27: 5 runs (01010)
    const mCenter = guardMatches(runs, i + 27, 5, mStart);
    if (!mCenter) continue;

    // Right guard at i + 56: 3 runs (101)
    const mEnd = guardMatches(runs, i + 56, 3, mStart);
    if (!mEnd) continue;

    // Right quiet zone check (when followed by a light run)
    if (i + 59 < numRuns && runs[i + 59] < mEnd * 1.4) continue;

    // Half-width balance check (each half = 42 modules)
    let leftWidth = 0;
    for (let k = 0; k < 24; k += 1) leftWidth += runs[i + 3 + k];
    let rightWidth = 0;
    for (let k = 0; k < 24; k += 1) rightWidth += runs[i + 32 + k];
    const halfRatio = leftWidth / Math.max(1, rightWidth);
    if (halfRatio < 0.65 || halfRatio > 1.55) continue;

    const estModule = (leftWidth + rightWidth) / 84;
    if (estModule / mStart < 0.50 || estModule / mStart > 2.0) continue;

    // Match 6 left digits (L/G) and 6 right digits (R)
    const leftRes = new Array(6);
    const rightRes = new Array(6);
    let ok = true;
    let errSum = 0;

    for (let d = 0; d < 6; d += 1) {
      const idx = i + 3 + d * 4;
      const m = matchDigit(runs[idx], runs[idx + 1], runs[idx + 2], runs[idx + 3], LG_PATTERNS);
      if (!m) {
        ok = false;
        break;
      }
      leftRes[d] = m;
      errSum += m.bestErr;
    }
    if (!ok) continue;

    for (let d = 0; d < 6; d += 1) {
      const idx = i + 32 + d * 4;
      const m = matchDigit(runs[idx], runs[idx + 1], runs[idx + 2], runs[idx + 3], R_PATTERNS);
      if (!m) {
        ok = false;
        break;
      }
      rightRes[d] = m;
      errSum += m.bestErr;
    }
    if (!ok) continue;

    const avgErr = errSum / 12;
    if (avgErr > 1.05) continue;

    const leftBest = leftRes.map((r) => r.best);
    const rightBest = rightRes.map((r) => r.best);

    let candidate = tryAssembleCandidate(leftBest, rightBest, avgErr);

    // If checksum or parity failed and exactly one digit had a very close runner-up, check it.
    if (!candidate && avgErr < 0.75) {
      let bestMargin = 0.28;
      let swapSide = null;
      let swapIdx = -1;
      for (let d = 0; d < 6; d += 1) {
        const margin = leftRes[d].secondErr - leftRes[d].bestErr;
        if (leftRes[d].second && margin < bestMargin) {
          bestMargin = margin;
          swapSide = 'left';
          swapIdx = d;
        }
      }
      for (let d = 0; d < 6; d += 1) {
        const margin = rightRes[d].secondErr - rightRes[d].bestErr;
        if (rightRes[d].second && margin < bestMargin) {
          bestMargin = margin;
          swapSide = 'right';
          swapIdx = d;
        }
      }
      if (swapSide === 'left') {
        const altLeft = leftBest.slice();
        altLeft[swapIdx] = leftRes[swapIdx].second;
        candidate = tryAssembleCandidate(altLeft, rightBest, avgErr + bestMargin / 12);
      } else if (swapSide === 'right') {
        const altRight = rightBest.slice();
        altRight[swapIdx] = rightRes[swapIdx].second;
        candidate = tryAssembleCandidate(leftBest, altRight, avgErr + bestMargin / 12);
      }
    }

    if (!candidate) continue;
    if (isbnOnly && !candidate.code.startsWith('978') && !candidate.code.startsWith('979')) {
      continue;
    }

    if (!bestResult || candidate.avgErr < bestResult.avgErr) {
      bestResult = candidate;
    }
  }

  return bestResult;
}

function buildRunsAdaptive(lum, len, reverse) {
  if (len < 100) return null;

  // Block min/max adaptive thresholding to tolerate uneven lighting and shadows.
  const blockSize = Math.max(10, Math.floor(len / 24));
  const numBlocks = Math.ceil(len / blockSize);
  const blockMin = new Uint8Array(numBlocks);
  const blockMax = new Uint8Array(numBlocks);

  let gMin = 255;
  let gMax = 0;

  for (let b = 0; b < numBlocks; b += 1) {
    const start = b * blockSize;
    const end = Math.min(len, start + blockSize);
    let mn = 255;
    let mx = 0;
    for (let k = start; k < end; k += 1) {
      const idx = reverse ? len - 1 - k : k;
      const v = lum[idx];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    blockMin[b] = mn;
    blockMax[b] = mx;
    if (mn < gMin) gMin = mn;
    if (mx > gMax) gMax = mx;
  }

  if (gMax - gMin < 18) return null;
  const globalMid = (gMin + gMax) * 0.5;

  const blockThresh = new Float32Array(numBlocks);
  for (let b = 0; b < numBlocks; b += 1) {
    let mn = 255;
    let mx = 0;
    const b0 = Math.max(0, b - 1);
    const b1 = Math.min(numBlocks - 1, b + 1);
    for (let j = b0; j <= b1; j += 1) {
      if (blockMin[j] < mn) mn = blockMin[j];
      if (blockMax[j] > mx) mx = blockMax[j];
    }
    if (mx - mn < 18) {
      // Expand window into neighboring blocks so shadowed quiet zones inherit ink/paper contrast.
      const e0 = Math.max(0, b - 4);
      const e1 = Math.min(numBlocks - 1, b + 4);
      for (let j = e0; j <= e1; j += 1) {
        if (blockMin[j] < mn) mn = blockMin[j];
        if (blockMax[j] > mx) mx = blockMax[j];
      }
    }
    blockThresh[b] = mx - mn >= 18 ? (mn + mx) * 0.5 : globalMid;
  }

  const runs = [];
  let curDark = false;
  let curLen = 0;
  let firstDark = false;

  for (let b = 0; b < numBlocks; b += 1) {
    const start = b * blockSize;
    const end = Math.min(len, start + blockSize);
    const thresh = blockThresh[b];
    for (let k = start; k < end; k += 1) {
      const idx = reverse ? len - 1 - k : k;
      const dark = lum[idx] < thresh;
      if (curLen === 0) {
        curDark = dark;
        firstDark = dark;
        curLen = 1;
      } else if (dark === curDark) {
        curLen += 1;
      } else {
        runs.push(curLen);
        curDark = dark;
        curLen = 1;
      }
    }
  }
  if (curLen > 0) runs.push(curLen);
  return { runs, firstDark };
}

function otsuThreshold(lum, len) {
  const hist = new Int32Array(256);
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    const v = lum[i];
    hist[v] += 1;
    sum += v;
  }
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 128;

  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = len - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const diff = mB - mF;
    const between = wB * wF * diff * diff;
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }
  return threshold;
}

function buildRunsGlobal(lum, len, threshold, reverse) {
  const runs = [];
  let curDark = false;
  let curLen = 0;
  let firstDark = false;

  for (let k = 0; k < len; k += 1) {
    const idx = reverse ? len - 1 - k : k;
    const dark = lum[idx] < threshold;
    if (curLen === 0) {
      curDark = dark;
      firstDark = dark;
      curLen = 1;
    } else if (dark === curDark) {
      curLen += 1;
    } else {
      runs.push(curLen);
      curDark = dark;
      curLen = 1;
    }
  }
  if (curLen > 0) runs.push(curLen);
  return { runs, firstDark };
}

export function decodeEan13FromScanline(luminance, len = luminance.length, options = {}) {
  const isbnOnly = Boolean(options.isbnOnly);
  if (len < 100) return null;

  // Pass 1: Local adaptive thresholding (forward + reversed for upside-down barcodes).
  for (const reverse of [false, true]) {
    const rle = buildRunsAdaptive(luminance, len, reverse);
    if (rle && rle.runs.length >= 59) {
      const hit = decodeRuns(rle.runs, rle.firstDark, isbnOnly);
      if (hit) return { ...hit, reversed: reverse };
    }
  }

  // Pass 2: Global Otsu thresholding fallback (sharp / high-contrast barcodes).
  const otsu = otsuThreshold(luminance, len);
  for (const reverse of [false, true]) {
    const rle = buildRunsGlobal(luminance, len, otsu, reverse);
    if (rle.runs.length >= 59) {
      const hit = decodeRuns(rle.runs, rle.firstDark, isbnOnly);
      if (hit) return { ...hit, reversed: reverse };
    }
  }

  return null;
}

function sampleHorizontal(data, width, y, outLum) {
  const row = y * width * 4;
  for (let x = 0; x < width; x += 1) {
    const p = row + x * 4;
    outLum[x] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
  }
  return width;
}

function sampleVertical(data, width, height, x, outLum) {
  const stride = width * 4;
  let p = x * 4;
  for (let y = 0; y < height; y += 1) {
    outLum[y] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
    p += stride;
  }
  return height;
}

function sampleSegment(data, width, height, x0, y0, x1, y1, outLum) {
  // Clip line segment to [0, width - 1] x [0, height - 1] using Liang-Barsky.
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x0, width - 1 - x0, y0, height - 1 - y0];

  for (let k = 0; k < 4; k += 1) {
    if (p[k] === 0) {
      if (q[k] < 0) return 0;
    } else {
      const r = q[k] / p[k];
      if (p[k] < 0) {
        if (r > t1) return 0;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return 0;
        if (r < t1) t1 = r;
      }
    }
  }

  const sx0 = x0 + t0 * dx;
  const sy0 = y0 + t0 * dy;
  const sx1 = x0 + t1 * dx;
  const sy1 = y0 + t1 * dy;
  const n = Math.floor(Math.max(Math.abs(sx1 - sx0), Math.abs(sy1 - sy0))) + 1;
  if (n < 100 || n > outLum.length) return 0;

  const stepX = (sx1 - sx0) / (n - 1);
  const stepY = (sy1 - sy0) / (n - 1);
  for (let i = 0; i < n; i += 1) {
    const x = Math.round(sx0 + stepX * i);
    const y = Math.round(sy0 + stepY * i);
    const idx = (y * width + x) * 4;
    outLum[i] = (77 * data[idx] + 150 * data[idx + 1] + 29 * data[idx + 2]) >> 8;
  }
  return n;
}

function buildScanPlan(width, height, thorough) {
  const plan = [];
  // Prioritized center-out horizontal fractions so center-aligned barcodes decode immediately.
  const hFractions = thorough
    ? [
        0.50, 0.45, 0.55, 0.40, 0.60, 0.35, 0.65, 0.30, 0.70, 0.25, 0.75,
        0.20, 0.80, 0.15, 0.85, 0.10, 0.90, 0.06, 0.94,
        0.48, 0.52, 0.43, 0.57, 0.38, 0.62, 0.33, 0.67, 0.28, 0.72,
      ]
    : [
        0.50, 0.46, 0.54, 0.42, 0.58, 0.36, 0.64, 0.30, 0.70, 0.22, 0.78, 0.14, 0.86,
      ];

  for (const f of hFractions) {
    const y = Math.max(0, Math.min(height - 1, Math.round(f * (height - 1))));
    plan.push({ type: 'h', y });
  }

  // Slightly rotated/offset scanlines (tilted books up to ~20 deg in fast, ~35 deg in thorough).
  const slopes = thorough ? [-0.12, 0.12, -0.24, 0.24, -0.40, 0.40, -0.60, 0.60] : [-0.12, 0.12, -0.24, 0.24];
  const tiltCenters = thorough ? [0.50, 0.35, 0.65, 0.22, 0.78] : [0.50, 0.36, 0.64];
  for (const slope of slopes) {
    const dy = (width - 1) * slope * 0.5;
    for (const f of tiltCenters) {
      const yc = f * (height - 1);
      plan.push({ type: 'seg', x0: 0, y0: yc - dy, x1: width - 1, y1: yc + dy });
    }
  }

  // Vertical scanlines (sideways books / rotated photos).
  const vFractions = thorough
    ? [0.50, 0.40, 0.60, 0.30, 0.70, 0.20, 0.80, 0.12, 0.88]
    : [0.50, 0.38, 0.62];
  for (const f of vFractions) {
    const x = Math.max(0, Math.min(width - 1, Math.round(f * (width - 1))));
    plan.push({ type: 'v', x });
  }

  if (thorough) {
    // Steeply tilted vertical scanlines for ~60-80 degree orientations.
    for (const slope of [-0.25, 0.25]) {
      const dx = (height - 1) * slope * 0.5;
      for (const f of [0.35, 0.50, 0.65]) {
        const xc = f * (width - 1);
        plan.push({ type: 'seg', x0: xc - dx, y0: 0, x1: xc + dx, y1: height - 1 });
      }
    }
  }

  return plan;
}

export function decodeAllEan13FromImageData(imageData, options = {}) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return [];
  const { data, width, height } = imageData;
  const thorough = Boolean(options.thorough);
  const isbnOnly = Boolean(options.isbnOnly);
  const maxLines = options.maxResults || (thorough ? 10 : 1);

  const maxDim = Math.ceil(Math.hypot(width, height)) + 4;
  const lum = new Uint8Array(maxDim);
  const plan = buildScanPlan(width, height, thorough);

  const hits = new Map(); // code -> best avgErr

  for (let s = 0; s < plan.length; s += 1) {
    const step = plan[s];
    let n = 0;
    if (step.type === 'h') {
      n = sampleHorizontal(data, width, step.y, lum);
    } else if (step.type === 'v') {
      n = sampleVertical(data, width, height, step.x, lum);
    } else {
      n = sampleSegment(data, width, height, step.x0, step.y0, step.x1, step.y1, lum);
    }
    if (n < 100) continue;

    const decoded = decodeEan13FromScanline(lum, n, { isbnOnly });
    if (decoded) {
      const prev = hits.get(decoded.code);
      if (prev === undefined || decoded.avgErr < prev) {
        hits.set(decoded.code, decoded.avgErr);
      }
      if (!thorough && hits.size >= maxLines) break;
    }
  }

  return [...hits.entries()]
    .sort((a, b) => {
      const aIsbn = a[0].startsWith('978') || a[0].startsWith('979') ? 0 : 1;
      const bIsbn = b[0].startsWith('978') || b[0].startsWith('979') ? 0 : 1;
      if (aIsbn !== bIsbn) return aIsbn - bIsbn;
      return a[1] - b[1];
    })
    .map(([code]) => code);
}

export function decodeEan13FromImageData(imageData, options = {}) {
  const results = decodeAllEan13FromImageData(imageData, { ...options, maxResults: 1 });
  return results.length ? results[0] : null;
}
