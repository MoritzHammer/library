// Zero-dependency lazy ZIP/Zip64 reader for client-side Kindle/e-book ZIP unpacking.
// Uses Blob.slice() + native DecompressionStream('deflate-raw') so even 300+ MB Kindle
// archives stream one book at a time without hitting reverse-proxy 413/504 limits or RAM spikes.

const KNOWN_EBOOK_EXTS = new Set(['epub', 'mobi', 'azw3', 'azw', 'prc']);
const KNOWN_NON_EBOOK_EXTS = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico',
  'txt', 'md', 'pdf', 'doc', 'docx', 'rtf',
  'mbp', 'mbp1', 'mbs', 'mbpv', 'apnx', 'han', 'pdr', 'ea', 'eal', 'phl', 'sdr', 'yjr', 'yj',
  'json', 'xml', 'html', 'htm', 'css', 'js', 'lua', 'log', 'ini', 'cfg', 'db', 'sqlite',
  'zip', 'rar', '7z', 'tar', 'gz', 'mp3', 'm4b', 'mp4',
]);

function readU64(view, offset) {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 0x100000000 + lo;
}

function decodeName(bytes, isUtf8) {
  try {
    return new TextDecoder(isUtf8 ? 'utf-8' : 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('windows-1252').decode(bytes);
    } catch {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
  }
}

export function isCandidateEbookPath(rawPath) {
  const norm = String(rawPath || '').replaceAll('\\', '/');
  if (!norm || norm.endsWith('/') || norm.includes('..') || norm.startsWith('/')) {
    return { kind: 'skip' };
  }
  const segs = norm.split('/');
  for (const seg of segs) {
    const low = seg.toLowerCase();
    if (low === '__macosx' || low.endsWith('.sdr') || seg.startsWith('._') || low === '.ds_store') {
      return { kind: 'skip' };
    }
  }
  const basename = (segs[segs.length - 1] || '').trim();
  if (!basename || basename.startsWith('.')) return { kind: 'skip' };
  const dot = basename.lastIndexOf('.');
  const ext = (dot > 0 && basename.length - dot - 1 <= 8)
    ? basename.slice(dot + 1).toLowerCase()
    : '';
  if (ext === 'kfx' || ext === 'azw8') return { kind: 'kfx', basename };
  if (KNOWN_EBOOK_EXTS.has(ext)) return { kind: 'ebook', basename, ext };
  if (ext && KNOWN_NON_EBOOK_EXTS.has(ext)) return { kind: 'skip' };
  return { kind: 'probe', basename, ext };
}

async function hasEbookMagic(blob) {
  const head = new Uint8Array(await blob.slice(0, 68).arrayBuffer());
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    return true;
  }
  if (head.length >= 68) {
    const sig = String.fromCharCode(...head.slice(60, 68));
    if (sig === 'BOOKMOBI' || sig === 'TEXtREAd') return true;
  }
  return false;
}

async function inflateRawBlob(compBlob) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('NO_DECOMPRESSION_STREAM');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = compBlob.stream().pipeThrough(ds);
  return new Response(stream).blob();
}

export async function inspectZipEbooks(zipFile) {
  const size = zipFile.size;
  if (size < 22) throw new Error('ZIP zu klein');

  const tailLen = Math.min(size, 65557);
  const tailStart = size - tailLen;
  const tailBuf = await zipFile.slice(tailStart, size).arrayBuffer();
  const tailView = new DataView(tailBuf);

  let eocdPos = -1;
  for (let i = tailLen - 22; i >= 0; i -= 1) {
    if (tailView.getUint32(i, true) === 0x06054b50) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen === tailLen) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) throw new Error('Kein gültiges ZIP-Verzeichnis gefunden');

  let cdCount = tailView.getUint16(eocdPos + 10, true);
  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOffset = tailView.getUint32(eocdPos + 16, true);

  // Zip64 EOCD Locator sits 20 bytes before EOCD.
  if (
    (cdCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
    && eocdPos >= 20
    && tailView.getUint32(eocdPos - 20, true) === 0x07064b50
  ) {
    const z64Offset = readU64(tailView, eocdPos - 12);
    const z64Buf = await zipFile.slice(z64Offset, z64Offset + 56).arrayBuffer();
    const z64View = new DataView(z64Buf);
    if (z64View.getUint32(0, true) === 0x06064b50) {
      cdCount = readU64(z64View, 32);
      cdSize = readU64(z64View, 40);
      cdOffset = readU64(z64View, 48);
    }
  }

  if (cdSize <= 0 || cdOffset + cdSize > size) {
    throw new Error('ZIP-Inhaltsverzeichnis beschädigt');
  }

  const cdBuf = await zipFile.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdBytes = new Uint8Array(cdBuf);
  const cdView = new DataView(cdBuf);

  const entries = [];
  let skippedKfx = 0;
  let unsupportedMethod = 0;
  let pos = 0;

  for (let i = 0; i < cdCount && pos + 46 <= cdBytes.length; i += 1) {
    if (cdView.getUint32(pos, true) !== 0x02014b50) break;
    const flags = cdView.getUint16(pos + 8, true);
    const method = cdView.getUint16(pos + 10, true);
    let compSize = cdView.getUint32(pos + 20, true);
    let uncompSize = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    let localOffset = cdView.getUint32(pos + 42, true);

    const nameBytes = cdBytes.subarray(pos + 46, pos + 46 + nameLen);
    const extraStart = pos + 46 + nameLen;
    const extraEnd = extraStart + extraLen;
    pos = extraEnd + commentLen;

    // Parse Zip64 extra field (header id 0x0001) if needed.
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      let ep = extraStart;
      while (ep + 4 <= extraEnd) {
        const hdrId = cdView.getUint16(ep, true);
        const dataLen = cdView.getUint16(ep + 2, true);
        ep += 4;
        if (hdrId === 0x0001 && ep + dataLen <= extraEnd) {
          let zp = ep;
          if (uncompSize === 0xffffffff && zp + 8 <= ep + dataLen) { uncompSize = readU64(cdView, zp); zp += 8; }
          if (compSize === 0xffffffff && zp + 8 <= ep + dataLen) { compSize = readU64(cdView, zp); zp += 8; }
          if (localOffset === 0xffffffff && zp + 8 <= ep + dataLen) { localOffset = readU64(cdView, zp); }
          break;
        }
        ep += dataLen;
      }
    }

    const rawPath = decodeName(nameBytes, (flags & 0x0800) !== 0);
    const check = isCandidateEbookPath(rawPath);
    if (check.kind === 'skip') continue;
    if (check.kind === 'kfx') {
      skippedKfx += 1;
      continue;
    }
    if ((flags & 0x0001) !== 0 || (method !== 0 && method !== 8)) {
      unsupportedMethod += 1;
      continue;
    }
    if (uncompSize > 150 * 1024 * 1024) continue;

    entries.push({
      basename: check.basename,
      needsProbe: check.kind === 'probe',
      method,
      compSize,
      localOffset,
      async extractFile() {
        const lhBuf = await zipFile.slice(localOffset, localOffset + 30).arrayBuffer();
        const lhView = new DataView(lhBuf);
        if (lhView.getUint32(0, true) !== 0x04034b50) {
          throw new Error('Ungültiger ZIP-Eintrag');
        }
        const lNameLen = lhView.getUint16(26, true);
        const lExtraLen = lhView.getUint16(28, true);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const compBlob = zipFile.slice(dataStart, dataStart + compSize);
        const blob = method === 0 ? compBlob : await inflateRawBlob(compBlob);
        if (!blob || blob.size === 0) return null;
        if (check.kind === 'probe' && !(await hasEbookMagic(blob))) {
          return null;
        }
        return new File([blob], check.basename, { type: 'application/octet-stream' });
      },
    });
  }

  return { entries, skippedKfx, unsupportedMethod };
}
