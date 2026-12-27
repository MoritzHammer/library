// Macht aus dem HTML eines Kapitels Sätze zum Vorlesen und teilt sie in Stücke von rund einer Minute.
// Die Aufteilung ist immer gleich, damit ein unterbrochenes Kapitel später weiterlaufen kann.

const SKIP = 'script, style, template, sup a, a sup, rt, rp, nav, [hidden]';
const BLOCKS = new Set([
  'P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE', 'ASIDE', 'HEADER',
  'FOOTER', 'FIGURE', 'FIGCAPTION', 'TABLE', 'TR', 'TD', 'TH', 'CAPTION', 'UL', 'OL', 'DL', 'DT', 'DD', 'HR',
]);
const PAUSE = { sentence: 0.3, paragraph: 0.6, heading: 1 };
const MAX_SENTENCE = 300;
const FIRST_PART = 220; // kurz, damit die Wiedergabe schnell beginnt
const PART = 700;
// Nach diesen Abkürzungen endet kein Satz.
const ABBREVIATION = /(?:^|[\s(„"»])(?:\d{1,4}|[A-Za-zÄÖÜ]|Dr|Prof|Hr|Fr|Nr|St|Str|Bd|Kap|vgl|bzw|ca|evtl|ggf|inkl|sog|Mr|Mrs|Ms|vs)\.$/;

function clean(text) {
  return text.replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
}

/** Absätze eines Kapitels: [{ text, heading }]. DOMParser führt nichts aus und lädt keine Bilder. */
export function chapterParagraphs(markup) {
  const doc = new DOMParser().parseFromString(markup || '', 'text/html');
  for (const el of doc.querySelectorAll(SKIP)) el.remove();
  const out = [];
  let buffer = '';
  const flush = (heading) => {
    const text = clean(buffer);
    buffer = '';
    if (/[\p{L}\p{N}]/u.test(text)) out.push({ text, heading });
  };
  const walk = (node, heading) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) buffer += child.data;
      else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.tagName === 'BR') { buffer += ' '; continue; }
        const block = BLOCKS.has(child.tagName);
        if (block) flush(heading);
        const inHeading = heading || /^H[1-6]$/.test(child.tagName);
        walk(child, inHeading);
        if (block) flush(inHeading);
      }
    }
  };
  walk(doc.body, false);
  flush(false);
  return out;
}

/** Teilt zu lange Sätze an Satzzeichen, sonst an Wörtern: Lange Eingaben brauchen am Handy zu viel Speicher. */
function splitLong(sentence) {
  const out = [];
  let rest = sentence;
  while (rest.length > MAX_SENTENCE) {
    const head = rest.slice(0, MAX_SENTENCE);
    const mark = Math.max(...[';', ':', ',', ' –'].map((c) => head.lastIndexOf(`${c} `) + c.length));
    const cut = mark > MAX_SENTENCE / 3 ? mark : head.lastIndexOf(' ');
    const at = cut > 0 ? cut : MAX_SENTENCE;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export function splitSentences(text) {
  const pieces = text.split(/(?<=[.!?…]["'«»“”‘’)\]]*)\s+/);
  const out = [];
  for (const piece of pieces) {
    const last = out[out.length - 1];
    if (last !== undefined && (ABBREVIATION.test(last) || /^\p{Ll}/u.test(piece))) out[out.length - 1] = `${last} ${piece}`;
    else out.push(piece);
  }
  return out.flatMap(splitLong).filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** Stücke eines Kapitels: [[{ text, pause }]]. Leer, wenn es nichts vorzulesen gibt (zum Beispiel nur ein Bild). */
export function chapterParts(markup) {
  const parts = [];
  let current = [];
  let size = 0;
  for (const { text, heading } of chapterParagraphs(markup)) {
    const sentences = splitSentences(text);
    sentences.forEach((sentence, i) => {
      const end = i === sentences.length - 1;
      current.push({ text: sentence, pause: end ? PAUSE[heading ? 'heading' : 'paragraph'] : PAUSE.sentence });
      size += sentence.length;
      if (size >= (parts.length ? PART : FIRST_PART)) {
        parts.push(current);
        current = [];
        size = 0;
      }
    });
  }
  if (current.length) parts.push(current);
  return parts;
}

export const partLength = (part) => part.reduce((sum, s) => sum + s.text.length, 0);
