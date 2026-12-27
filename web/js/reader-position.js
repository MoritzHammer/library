// Lesestelle im EPUB: rechnet zwischen Buchseite und Textstelle um und liest oder setzt die Stelle im Kapitel.
// Eine Stelle ist { chapter, at }; at ist der Anteil des Kapiteltexts davor (0 bis 1), unabhängig von Schrift und Bildschirm.

const TOP = 16;
// Gemessen wird etwas unter dem oberen Rand, damit eine angeschnittene Zeile nicht zählt.
const PROBE = 48;

/**
 * Umrechnung für ein Buch. Enthält das EPUB die Seitenzahlen der Druckausgabe und passen sie zur Seitenzahl des
 * Buchs, gelten sie; sonst verteilt sich die Seitenzahl gleichmäßig auf den Text.
 */
export function createPageMap(toc, pageCount) {
  const total = toc.total_chapters;
  let sizes = toc.chapters.map((c) => c.chars || 0);
  // Ältere Offline-Kopien ohne Textlängen und reine Bildbände: alle Kapitel gleich lang.
  if (!sizes.some((n) => n > 0)) sizes = sizes.map(() => 1);
  const starts = [];
  let length = 0;
  for (const n of sizes) { starts.push(length); length += n; }

  const printed = toc.pages || [];
  const last = printed.length ? printed[printed.length - 1].page : 0;
  const usePrinted = printed.length > 1 && (!pageCount || Math.abs(last - pageCount) <= pageCount * 0.1);
  const count = pageCount > 0 ? pageCount : null;

  return {
    hasPages: total > 0 && (usePrinted || count !== null),
    positionOf(page) {
      if (usePrinted) {
        const hit = printed.findLast((p) => p.page <= page) || printed[0];
        return { chapter: hit.chapter, at: hit.at };
      }
      const offset = ((Math.min(Math.max(page, 1), count) - 1) / count) * length;
      let chapter = sizes.findIndex((n, i) => n > 0 && offset < starts[i] + n);
      if (chapter < 0) chapter = total - 1;
      return { chapter, at: Math.max(0, (offset - starts[chapter]) / (sizes[chapter] || 1)) };
    },
    pageAt(chapter, at) {
      if (usePrinted) {
        const hit = printed.findLast((p) => p.chapter < chapter || (p.chapter === chapter && p.at <= at + 1e-6));
        return (hit || printed[0]).page;
      }
      if (!count) return null;
      const offset = starts[chapter] + at * sizes[chapter];
      return Math.min(count, Math.floor((offset / length) * count + 1e-6) + 1);
    },
  };
}

/** Kapitel, das der Reader bis 0.5.0 mit dieser Seite gespeichert hat: Dort war die Seite nur aus dem Kapitel geschätzt. */
function isOldEstimate(state, totalChapters, pageCount) {
  if (!Number.isInteger(state.current_chapter) || !pageCount) return false;
  return state.current_page === Math.round(((state.current_chapter + 1) / totalChapters) * pageCount);
}

/** Einstieg für einen gespeicherten Stand. page bleibt genau so stehen, wie sie gespeichert ist. */
export function startPosition(state, { map, toc, pageCount, local }) {
  const chapter = Math.min(Math.max(0, state.current_chapter || 0), Math.max(0, toc.total_chapters - 1));
  const page = map.hasPages && state.current_page != null ? Math.max(1, state.current_page) : null;
  const sameSpot = local && local.chapter < toc.total_chapters
    && (page === null ? local.chapter === chapter : local.page === page);
  if (sameSpot) return { chapter: local.chapter, at: local.at, page };
  if (page === null || isOldEstimate(state, toc.total_chapters, pageCount)) return { chapter, at: 0, page };
  return { ...map.positionOf(page), page };
}

const localKey = (bookId, fileId) => `mh_reader_pos:${bookId}:${fileId}`;

/** Genaue Stelle auf diesem Gerät, feiner als eine Seite. */
export function readLocalPosition(bookId, fileId) {
  try {
    const pos = JSON.parse(localStorage.getItem(localKey(bookId, fileId)));
    return Number.isInteger(pos?.chapter) && pos.at >= 0 && pos.at <= 1 ? pos : null;
  } catch {
    return null;
  }
}

export function writeLocalPosition(bookId, fileId, { chapter, at, page }) {
  try { localStorage.setItem(localKey(bookId, fileId), JSON.stringify({ chapter, at, page })); } catch { /* dann gilt der Seitenanfang */ }
}

function textIndex(root) {
  const nodes = [];
  let length = 0;
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.data.trim()) continue;
    nodes.push({ node, start: length });
    length += node.data.length;
  }
  return { nodes, length };
}

function rectOf(node, offset) {
  const range = node.ownerDocument.createRange();
  range.setStart(node, Math.min(offset, node.data.length - 1));
  range.setEnd(node, Math.min(offset, node.data.length - 1) + 1);
  return range.getBoundingClientRect();
}

/** Kleinster Index in [0, n), für den test gilt; sonst n. */
function firstIndex(n, test) {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (test(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Scrollt win so, dass die Stelle at von root oben steht. */
export function scrollToPosition(win, root, at) {
  const { nodes, length } = textIndex(root);
  if (at <= 0 || !nodes.length) {
    win.scrollTo(0, 0);
    return;
  }
  const target = Math.min(length - 1, Math.round(at * length));
  const hit = nodes[firstIndex(nodes.length, (i) => nodes[i].start > target) - 1];
  win.scrollTo(0, Math.max(0, win.scrollY + rectOf(hit.node, target - hit.start).top - TOP));
}

/** Stelle, die in win oben zu sehen ist. */
export function readPosition(win, root) {
  const { nodes, length } = textIndex(root);
  if (win.scrollY <= 0 || !nodes.length) return 0;
  const below = (node, offset) => rectOf(node, offset).bottom > PROBE;
  const i = firstIndex(nodes.length, (k) => below(nodes[k].node, nodes[k].node.data.length - 1));
  if (i === nodes.length) return 1;
  const { node, start } = nodes[i];
  return (start + firstIndex(node.data.length, (k) => below(node, k))) / length;
}

/** Hält die Stelle im Kapitelrahmen fest und meldet, wenn der Leser weiterblättert. */
export function trackFrame(frame, { onMove }) {
  let at = 0;
  let placed = null; // Zustand nach dem Setzen: Erst eine Abweichung davon ist Lesen.

  const view = () => {
    const doc = frame.hidden ? null : frame.contentDocument;
    const root = doc?.querySelector('.reader-doc');
    return root ? { win: frame.contentWindow, root, page: doc.documentElement } : null;
  };
  const place = () => {
    const v = view();
    if (!v) return;
    scrollToPosition(v.win, v.root, at);
    placed = { y: v.win.scrollY, width: v.win.innerWidth };
  };
  const sample = () => {
    const v = placed && view();
    if (!v) return;
    // Gedrehtes Handy: Der Text bricht neu um, die Stelle bleibt.
    if (v.win.innerWidth !== placed.width) { place(); return; }
    if (Math.abs(v.win.scrollY - placed.y) < 2) return;
    placed.y = v.win.scrollY;
    const atEnd = v.win.scrollY + v.win.innerHeight >= v.page.scrollHeight - 2;
    at = readPosition(v.win, v.root);
    onMove({ at, atEnd });
  };

  frame.addEventListener('load', place);
  // Abfragen statt scroll-Ereignis: Safari meldet Ereignisse aus einem Rahmen ohne Skripte nicht nach außen.
  const timer = setInterval(sample, 1000);
  return {
    sample,
    /** Vor dem Laden eines Kapitels: Dort soll der Text stehen, sobald er da ist. */
    expect(next) { at = next; placed = null; },
    stop() { clearInterval(timer); frame.removeEventListener('load', place); },
  };
}
