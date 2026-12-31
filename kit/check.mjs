#!/usr/bin/env node
// Prüft eine App gegen die festen Werte und Regeln des Kits. Aufruf im App-Ordner: node kit/check.mjs
// Ausnahme für eine Zeile: Kommentar „kit-ok: Grund“ in derselben Zeile.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const MAX_LINES = 600;
const BREAKPOINTS = new Set(['640px', '641px', '960px', '961px', '1200px', '1201px']);
const COLOR_PROPS = /^(color|background|background-color|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|outline(-color)?|fill|stroke|box-shadow|text-decoration(-color)?|caret-color|accent-color)$/;
const NAMED = /\b(white|black|red|blue|green|yellow|orange|purple|pink|gray|grey|brown|gold|silver|navy|teal)\b/i;
const SPACE_PROPS = /^(gap|row-gap|column-gap|(padding|margin)(-(top|right|bottom|left|block|inline)(-(start|end))?)?)$/;

export function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'target', '.git', 'test-results'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}

export const hashFile = (p) => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16);

const blank = (m) => m.replace(/[^\n]/g, ' ');

/** Zerlegt CSS in { prop, value, line } und { media, line }. */
function parseCss(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  const lineOf = (i) => clean.slice(0, i).split('\n').length;
  const decls = [...clean.matchAll(/(?<=[{;]\s*)([\w-]+)\s*:\s*([^;{}]+)(?=[;}])/g)].map((m) => ({ prop: m[1], value: m[2].trim(), line: lineOf(m.index) }));
  const medias = [...clean.matchAll(/@media([^{]+)\{/g)].map((m) => ({ media: m[1], line: lineOf(m.index) }));
  return { decls, medias };
}

export function checkCss(text) {
  const out = [];
  const add = (line, msg) => out.push({ line, msg });
  const { decls, medias } = parseCss(text);
  for (const { media, line } of medias) {
    for (const [, w] of media.matchAll(/width\s*(?::|[<>]=?)\s*([\d.]+\w+)/g)) {
      if (!BREAKPOINTS.has(w)) add(line, `Breakpoint ${w}: erlaubt sind 640, 960 und 1200 px.`);
    }
  }
  for (const { prop, value, line } of decls) {
    const plain = value.replace(/var\([^()]*\)/g, 'VAR');
    if (/#[0-9a-f]{3,8}\b|\b(rgb|hsl|hwb|lab|lch|oklab|oklch)a?\(/i.test(plain)) add(line, `Feste Farbe in ${prop}: Token wie var(--ink) verwenden.`);
    else if (COLOR_PROPS.test(prop) && NAMED.test(plain)) add(line, `Farbname in ${prop}: Token wie var(--red) verwenden.`);
    if (prop.startsWith('--')) continue;
    if (/!important/.test(value)) add(line, `!important in ${prop}: Selektor genauer machen.`);
    if ((prop === 'font-size' && !/^(VAR|inherit|1em)$/.test(plain)) || (prop === 'font' && plain !== 'inherit')) add(line, `${prop}: ${value}. Erlaubt sind --text-xs/sm/md/lg und --title-sm/md/lg.`);
    if (prop === 'font-family' && !/^(VAR|inherit)$/.test(plain)) add(line, 'font-family: nur --font-display, --font-serif, --font-sans, --font-mono.');
    if (prop === 'z-index' && !/^(VAR|auto|-?[0-4])$/.test(plain)) add(line, `z-index: ${value}. Erlaubt sind 0 bis 4 oder ein Token --z-…`);
    if (/border.*radius/.test(prop) && !/^((VAR|0|50%|inherit)\s*)+$/.test(plain)) add(line, `${prop}: ${value}. Erlaubt sind --radius-sm und --radius-md.`);
    if (SPACE_PROPS.test(prop)) {
      const bad = [...plain.matchAll(/(\d*\.?\d+)(px|rem|em)\b/g)].filter(([, n, unit]) => !(unit === 'px' && Number(n) <= 2));
      if (bad.length) add(line, `${prop}: ${value}. Abstände nur mit --space-1 bis --space-7.`);
    }
    if (/backdrop-filter/.test(prop)) add(line, 'Glas gibt es nur in der Hülle des Kits.');
    if (prop === 'background' || prop === 'background-image') { if (/gradient\(/.test(value)) add(line, 'Keine Farbverläufe auf Flächen.'); }
    if (/^animation/.test(prop) && /infinite/.test(value)) add(line, 'Keine Endlosanimation.');
  }
  return out;
}

const LINE_RULES = {
  js: [
    [/\b(window\.)?(alert|confirm|prompt)\s*\(/, 'Browser-Dialog: confirmDialog oder toast aus /kit/js/ui.js verwenden.'],
    [/\.(innerHTML|outerHTML)\s*\+?=|insertAdjacentHTML/, 'HTML nur mit render(el, html`…`) schreiben.'],
    [/\bfetch\s*\(/, 'Anfragen über api aus /kit/js/api.js.'],
    [/<[a-z][^>]*\sstyle=/i, 'style-Attribut: Die CSP blockiert es. Klasse oder el.style.setProperty verwenden.'],
    [/function\s+(esc|escapeHtml|toast)\b|const\s+(esc|escapeHtml|toast)\s*=/, 'Helfer gibt es schon im Kit.'],
    [/(from|import)\s*\(?\s*['"]https?:/, 'Keine fremden Skripte laden.'],
  ],
  html: [
    [/\sstyle=/i, 'style-Attribut: Die CSP blockiert es.'],
    [/<script(?![^>]*\ssrc=)/i, 'Inline-Skript: Die CSP blockiert es.'],
    [/\son[a-z]+=/i, 'Ereignis-Attribut: Die CSP blockiert es.'],
    [/<(script|link|img)[^>]*(src|href)=["']https?:/i, 'Keine fremden Dateien einbinden.'],
  ],
  rs: [
    [/\.begin\(\)/, 'Schreibtransaktion mit begin_write(&db) beginnen.'],
    [/let _ = sqlx::query/, 'Fehler beim Schreiben nicht verwerfen.'],
  ],
};

export function checkLines(ext, text) {
  const out = [];
  const lines = text.split('\n');
  lines.forEach((l, i) => {
    if (l.includes('\u2014')) out.push({ line: i + 1, msg: 'Gedankenstrich: Komma, Punkt oder Doppelpunkt verwenden.' });
    for (const [re, msg] of LINE_RULES[ext] || []) if (re.test(l)) out.push({ line: i + 1, msg });
  });
  if (['js', 'css', 'rs'].includes(ext) && lines.length > MAX_LINES) out.push({ line: MAX_LINES, msg: `${lines.length} Zeilen: ab ${MAX_LINES} aufteilen.` });
  return out;
}

/** Vergleicht die Kopie des Kits mit kit.lock.json. */
export function checkLock(app, dirs = ['kit', 'web/kit']) {
  const lockPath = join(app, 'kit.lock.json');
  if (!existsSync(lockPath)) return [`kit.lock.json fehlt. Kit mit tools/${dirs[0] === 'kit' ? 'sync' : 'sync-hugo'}.mjs einspielen.`];
  const { files } = JSON.parse(readFileSync(lockPath, 'utf8'));
  const have = new Set(dirs.flatMap((d) => walk(join(app, d))).map((p) => relative(app, p).split(sep).join('/')));
  const out = [];
  for (const [file, hash] of Object.entries(files)) {
    if (!have.delete(file)) out.push(`${file} fehlt.`);
    else if (hashFile(join(app, file)) !== hash) out.push(`${file} wurde in der App geändert. Änderungen gehören ins Kit.`);
  }
  for (const file of have) out.push(`${file} gehört nicht zum Kit. Eigenes liegt außerhalb von kit/.`);
  return out;
}

/** Die messbaren Regeln laufen nur, wenn die App sie in ihren Browser-Tests aufruft. */
export function checkTests(app) {
  const runs = walk(join(app, 'tests')).some((p) => /\.m?js$/.test(p) && /\bdesignTests\s*\(/.test(readFileSync(p, 'utf8')));
  return runs ? [] : ['tests/: designTests aus kit/design.mjs wird nirgends aufgerufen, die Regeln für die Oberfläche prüft also niemand.'];
}

const LATEST = 'https://raw.githubusercontent.com/MoritzHammer/bauhaus-kit/main/VERSION';

/** Hinweis, wenn das Kit der App zwei oder mehr Zwischenversionen zurückliegt. */
export function behind(have, latest) {
  const [a, b] = [have, latest].map((v) => /^(\d+)\.(\d+)\.\d+$/.exec(v.trim())?.slice(1).map(Number));
  if (!a || !b) return '';
  const steps = b[0] === a[0] ? b[1] - a[1] : Infinity * (b[0] - a[0]);
  return steps >= 2 ? `Hinweis: Diese App nutzt Kit ${have.trim()}, aktuell ist ${latest.trim()}. Mit tools/sync.mjs aktualisieren.` : '';
}

/** Ohne Netz bleibt der Hinweis aus. Er lässt die Prüfung nie scheitern. */
async function versionHint(dir) {
  const lock = join(dir, 'kit.lock.json');
  if (!existsSync(lock)) return '';
  try {
    const res = await fetch(LATEST, { signal: AbortSignal.timeout(4000) });
    return res.ok ? behind(JSON.parse(readFileSync(lock, 'utf8')).version, await res.text()) : '';
  } catch { return ''; }
}

export const HUGO_DIRS = ['themes/bauhaus-kit', 'static/kit'];

/** Hugo-Seite: eigene Dateien in assets, static, layouts und content (Shortcodes) prüfen, die Kopien des Kits nur über die Sperrdatei. */
export function checkSite(site, opts) {
  const own = ['assets', 'static', 'layouts'].flatMap((d) => walk(join(site, d))).filter((p) => !relative(site, p).startsWith(join('static', 'kit') + sep));
  return checkFiles(site, checkLock(site, HUGO_DIRS), own, opts);
}

export function checkApp(app, opts) {
  const files = [...walk(join(app, 'web')), ...walk(join(app, 'src'))].filter((p) => !relative(app, p).startsWith(join('web', 'kit') + sep));
  return checkFiles(app, [...checkLock(app), ...checkTests(app)], files, opts);
}

/** Altlasten: kit.baseline.json listet bekannte Verstöße (Datei, Meldung, Zeilentext). Nur neue Verstöße blockieren. */
const baselineKey = (file, msg, text) => `${file}|${msg}|${text.trim()}`;

function loadBaseline(app) {
  const p = join(app, 'kit.baseline.json');
  const counts = new Map();
  if (existsSync(p)) for (const k of JSON.parse(readFileSync(p, 'utf8'))) counts.set(k, (counts.get(k) || 0) + 1);
  return counts;
}

function checkFiles(app, problems, files, { collect } = {}) {
  const baseline = collect ? new Map() : loadBaseline(app);
  for (const file of files) {
    const ext = file.split('.').pop();
    if (!['css', 'js', 'html', 'rs'].includes(ext)) continue;
    const text = readFileSync(file, 'utf8');
    const lines = text.split('\n');
    const found = [...(ext === 'css' ? checkCss(text) : []), ...checkLines(ext, text)];
    for (const { line, msg } of found.sort((a, b) => a.line - b.line)) {
      if (/kit-ok:\s*\S/.test(lines[line - 1])) continue;
      const rel = relative(app, file).split(sep).join('/');
      const key = baselineKey(rel, msg, lines[line - 1]);
      if (collect) { collect.push(key); continue; }
      if (baseline.get(key) > 0) { baseline.set(key, baseline.get(key) - 1); continue; }
      problems.push(`${rel}:${line}  ${msg}`);
    }
  }
  return problems;
}

if (process.argv[1]?.endsWith('check.mjs')) {
  const dir = process.argv[2] || '.';
  const check = existsSync(join(dir, 'themes/bauhaus-kit')) ? checkSite : checkApp;
  if (process.argv.includes('--write-baseline')) {
    const keys = [];
    check(dir, { collect: keys });
    writeFileSync(join(dir, 'kit.baseline.json'), `${JSON.stringify(keys.sort(), null, 2)}\n`);
    console.log(`${keys.length} bekannte Verstöße in kit.baseline.json. Neue Verstöße blockieren weiter, Altlasten bitte nach und nach abbauen.`);
    process.exit(0);
  }
  const problems = check(dir);
  for (const p of problems) console.log(p);
  console.log(problems.length ? `\n${problems.length} Verstöße gegen das Kit.` : 'Kit-Prüfung bestanden.');
  const hint = await versionHint(dir);
  if (hint) console.log(process.env.GITHUB_ACTIONS ? `::warning::${hint}` : hint);
  process.exit(problems.length ? 1 : 0);
}
