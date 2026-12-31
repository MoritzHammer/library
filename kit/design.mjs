// Messbare Regeln im echten Browser. Die App ruft designTests(test, expect, ['#/', '#/mehr']) auf.
const SIZES = [['Kleines Handy', 320, 640, true], ['Handy', 390, 844, true], ['Tablet hoch', 820, 1180, true], ['Tablet quer', 1024, 768, true], ['Desktop', 1440, 900, false]];
const MAX_CONTROLS = 25;
const MAX_SCREENS = 6;

/** Läuft im Browser und gibt Verstöße als Text zurück. */
function measure({ maxControls, maxScreens }) {
  const out = [];
  const shown = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getClientRects().length > 0;
  const name = (el) => `${el.tagName.toLowerCase()}.${el.className?.baseVal ?? el.className} „${(el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 30)}“`;
  // Ein Raster mit Pfeiltasten (role="grid") ist ein einziges Element: Nur die Zelle, die Tab erreicht, zählt mit.
  const controls = [...document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, summary')]
    .filter((el) => shown(el) && !el.matches('[role="grid"] [tabindex="-1"]'));
  const tap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tap')) || 44;

  for (const el of controls) {
    const text = el.innerText || el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.getAttribute('title');
    if (!text?.trim()) out.push(`Ohne Namen: ${name(el)}`);
    if (el.classList.contains('skip-link') || el.closest('[role="grid"]') || getComputedStyle(el).display === 'inline') continue; // Links im Fließtext
    const target = el.matches('input[type="checkbox"], input[type="radio"]') ? el.closest('label') || el : el;
    const r = target.getBoundingClientRect();
    if (r.width < tap - 0.5 || r.height < tap - 0.5) out.push(`Zu klein (${Math.round(r.width)} x ${Math.round(r.height)}): ${name(el)}`);
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`Seite ist ${document.documentElement.scrollWidth} px breit statt ${innerWidth}`);
  const h1 = [...document.querySelectorAll('h1')].filter(shown).length;
  if (h1 !== 1) out.push(`${h1} Hauptüberschriften statt einer`);
  const main = document.querySelector('#main');
  const firstView = controls.filter((el) => main.contains(el) && el.getBoundingClientRect().top < innerHeight);
  const filled = firstView.filter((el) => el.matches('.btn--primary, .btn--accent'));
  if (filled.length > 1) out.push(`${filled.length} gefüllte Hauptknöpfe im ersten Blick`);
  if (firstView.length > maxControls) out.push(`${firstView.length} Bedienelemente im ersten Blick, höchstens ${maxControls}`);

  if (innerWidth >= 390 && innerWidth <= 640 && document.documentElement.scrollHeight > innerHeight * maxScreens) out.push(`Seite ist ${(document.documentElement.scrollHeight / innerHeight).toFixed(1)} Bildschirme lang, höchstens ${maxScreens}`);
  for (const mark of [...document.querySelectorAll('.poster .badge')].filter(shown)) {
    const [m, p] = [mark, mark.closest('.poster')].map((el) => el.getBoundingClientRect());
    if (m.top < p.top + p.height / 3) out.push(`Verdeckt den Titel auf dem Bild: ${name(mark)}`);
  }

  // Name der App und Ziele stehen in einer Zeile und sind ganz zu lesen.
  for (const el of [...document.querySelectorAll('.wordmark, .nav-tab, .bottom-nav a')].filter(shown)) {
    const text = document.createRange();
    text.selectNodeContents(el);
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) {
      if (!words.currentNode.data.trim() || words.currentNode.parentElement.closest('.visually-hidden')) continue;
      text.selectNodeContents(words.currentNode);
      if (new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size > 1) out.push(`Bricht um: ${name(el)}`);
    }
    if (el.matches('.wordmark') && el.scrollWidth > el.clientWidth + 1) out.push(`Abgeschnitten: ${name(el)}`);
  }

  const nav = [...document.querySelectorAll('.bottom-nav a')].filter(shown);
  if (nav.length > 5) out.push(`${nav.length} Ziele in der unteren Leiste, höchstens 5`);
  if (nav.length && nav.at(-1).dataset.tab !== 'mehr') out.push('Letztes Ziel der unteren Leiste ist nicht „Mehr“');

  // Kontrast: nur Text auf einfarbigem Grund, Bilder werden übersprungen.
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const over = (color, base) => {
    ctx.fillStyle = `rgb(${base.join(' ')})`; ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const lum = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const paper = over(getComputedStyle(document.body).backgroundColor, [255, 255, 255]);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (!walker.currentNode.data.trim() || !shown(el) || el.closest(':disabled, .poster, .skip-link, .visually-hidden, script, style')) continue;
    const chain = [];
    for (let p = el; p && p !== document.body; p = p.parentElement) chain.unshift(getComputedStyle(p).backgroundColor);
    const bg = chain.reduce((base, c) => over(c, base), paper);
    const s = getComputedStyle(el);
    const [a, b] = [lum(over(s.color, bg)), lum(bg)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    const px = parseFloat(s.fontSize);
    const need = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    if (ratio < need) out.push(`Kontrast ${ratio.toFixed(1)} statt ${need}: ${name(el)}`);
    if (px < 10.9) out.push(`Schrift ${px} px: ${name(el)}`);
  }
  return [...new Set(out)];
}

export async function designProblems(page) {
  return page.evaluate(measure, { maxControls: MAX_CONTROLS, maxScreens: MAX_SCREENS });
}

export function designTests(test, expect, views, { prepare } = {}) {
  for (const [device, width, height, hasTouch] of SIZES) {
    for (const colorScheme of ['light', 'dark']) {
      test(`Design: ${device}, ${colorScheme === 'dark' ? 'Nacht' : 'Tag'}`, async ({ browser, baseURL }) => {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch, colorScheme, baseURL, reducedMotion: 'reduce' });
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
        await prepare?.(page);
        const problems = {};
        for (const view of views) {
          await page.goto(`/${view}`);
          await expect(page.locator('#main h1').first()).toBeVisible();
          await page.waitForLoadState('networkidle');
          const found = await designProblems(page);
          if (found.length) problems[view] = found;
        }
        expect(problems).toEqual({});
        expect(errors).toEqual([]);
        await page.close();
      });
    }
  }
}
