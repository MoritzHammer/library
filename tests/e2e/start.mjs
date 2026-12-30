// Kopie aus dem Bauhaus-Kit 0.12.0 (tools/start.mjs). Kommt mit dem nächsten Einspielen des Kits als kit/start.mjs, dann hier löschen.
// Misst in den Browser-Tests, wie schnell die App startet, und bricht ab, wenn sie über die Grenzen kommt.
// Prüft außerdem, was am Start aus dem Speicher schiefgehen kann: neue Version und abgelaufene Anmeldung.
// In tests/e2e/app.spec.mjs: startTests(test, expect, { ready: (page) => page.locator('…') });
import { request, createServer } from 'node:http';

/** Wartezeit je Anfrage wie im Mobilfunk. Ohne sie fällt auf dem eigenen Rechner nicht auf, wie viele Wege der Start braucht. */
const DELAY_MS = 60;
/** Erster Start: nichts gespeichert. Wieder öffnen: Service Worker und Speicher sind da. */
export const LIMITS = {
  first: { ms: 2500, requests: 80, kb: 400 },
  again: { ms: 1000, requests: 20, kb: 50 },
};

const LOGIN = '/anmeldung-am-proxy';

/**
 * Stellt sich zwischen Browser und App, verzögert jede Antwort und zählt mit.
 * release: { from, to } spielt eine neue Version vor. expired: 'alles' oder 'api' spielt eine abgelaufene Anmeldung vor.
 */
async function slowProxy(target, apiExpired) {
  const { hostname, port } = new URL(target);
  const seen = { requests: 0, bytes: 0, paths: [] };
  const mode = { release: null, expired: null };
  const server = createServer((req, res) => {
    seen.paths.push(req.url);
    if (req.url === LOGIN) { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>Anmeldung</h1>'); return; }
    const api = req.url.startsWith('/api/');
    if (mode.expired === 'alles' || (mode.expired === 'api' && api)) {
      if (api && apiExpired === 401) res.writeHead(401);
      else res.writeHead(302, { location: LOGIN });
      res.end();
      return;
    }
    const { release } = mode;
    const headers = { ...req.headers };
    if (release) { delete headers['accept-encoding']; delete headers['if-none-match']; }
    const up = request({ hostname, port, path: req.url, method: req.method, headers }, (answer) => {
      if (release && /javascript|html/.test(answer.headers['content-type'])) {
        let text = '';
        answer.setEncoding('utf8').on('data', (chunk) => { text += chunk; }).on('end', () => {
          const { 'content-length': _, etag, ...rest } = answer.headers;
          res.writeHead(answer.statusCode, rest);
          res.end(text.replaceAll(release.from, release.to));
        });
        return;
      }
      setTimeout(() => {
        seen.requests += 1;
        res.writeHead(answer.statusCode, answer.headers);
        answer.on('data', (chunk) => { seen.bytes += chunk.length; });
        answer.pipe(res);
      }, DELAY_MS);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    mode,
    take() { const now = { ...seen }; Object.assign(seen, { requests: 0, bytes: 0, paths: [] }); return now; },
    close() { server.closeAllConnections(); server.close(); },
  };
}

/** Öffnet die App und liefert Millisekunden bis zum Inhalt, Anfragen und KB. */
async function start(context, proxy, path, ready) {
  proxy.take();
  const page = await context.newPage();
  const began = performance.now();
  await page.goto(proxy.url + path, { waitUntil: 'commit' });
  await ready(page).first().waitFor();
  const ms = Math.round(performance.now() - began);
  const { requests, bytes } = proxy.take();
  // Der nächste Start zählt erst, wenn der Service Worker alles gespeichert hat.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
  await page.waitForLoadState('networkidle');
  await page.close();
  return { ms, requests, kb: Math.round(bytes / 1024) };
}

/**
 * ready: Element, das erst da ist, wenn der Inhalt steht, also nicht die leere Hülle.
 * limits: eigene Grenzen, etwa { again: { ms: 1500 } }. Enger geht immer, weiter nur mit Grund in der AGENTS.md.
 * apiExpired: 401, wenn der Proxy Anfragen an /api bei abgelaufener Anmeldung ablehnt statt umzuleiten.
 */
export function startTests(test, expect, { ready, path = '/', limits = {}, apiExpired = 302 }) {
  test('Startzeit: erster Start und wieder öffnen', async ({ browser, baseURL }, info) => {
    test.setTimeout(90_000);
    const proxy = await slowProxy(baseURL, apiExpired);
    const runs = { first: [], again: [] };
    try {
      // Dreimal, und der schnellste Lauf zählt: Ein ausgelasteter Rechner macht nur langsamer, nie schneller.
      for (let i = 0; i < 3; i++) {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
        for (const kind of ['first', 'again']) runs[kind].push(await start(context, proxy, path, ready));
        await context.close();
      }
    } finally { proxy.close(); }
    for (const [kind, name] of [['first', 'Erster Start'], ['again', 'Wieder öffnen']]) {
      const best = runs[kind].reduce((a, b) => (b.ms < a.ms ? b : a));
      const max = { ...LIMITS[kind], ...limits[kind] };
      const text = `${name}: ${best.ms} ms, ${best.requests} Anfragen, ${best.kb} KB`;
      console.log(text);
      info.annotations.push({ type: 'Startzeit', description: text });
      for (const key of ['ms', 'requests', 'kb']) expect.soft(best[key], `${text}. Grenze für ${key}: ${max[key]}`).toBeLessThanOrEqual(max[key]);
    }
  });
  /** Ruft run mit einer App auf, die schon einmal offen war, also aus dem Speicher startet. */
  const installed = (name, run) => test(name, async ({ browser, baseURL }) => {
    test.setTimeout(60_000);
    const proxy = await slowProxy(baseURL, apiExpired);
    const context = await browser.newContext({ serviceWorkers: 'allow' });
    try {
      await start(context, proxy, path, ready);
      const page = await context.newPage();
      await run({ page, proxy, open: () => page.goto(proxy.url + path, { waitUntil: 'commit' }) });
    } finally { await context.close(); proxy.close(); }
  });

  installed('Neue Version: Erst läuft die alte vollständig weiter, beim nächsten Öffnen kommt die neue', async ({ page, proxy, open }) => {
    const from = (await (await fetch(`${proxy.url}/sw.js`)).text()).match(/\b[0-9a-f]{16}\b/)[0];
    const to = 'f'.repeat(16);
    const main = () => page.locator('script[type="module"][src]').first().evaluate((el) => el.src);
    proxy.mode.release = { from, to };
    await open();
    await ready(page).first().waitFor();
    expect(await main()).toContain(from);
    await expect.poll(() => page.evaluate(async ([v, p]) => {
      const key = (await caches.keys()).find((k) => k.endsWith(v));
      return Boolean(key && await (await caches.open(key)).match(p)) && !(await navigator.serviceWorker.getRegistration()).installing;
    }, [to, path]), { timeout: 20_000 }).toBe(true);
    proxy.take();
    expect(await page.evaluate((src) => fetch(src).then((r) => r.text()), await main())).toContain(from);
    expect(proxy.take().paths.filter((p) => p.includes(from))).toEqual([]);
    await open();
    await ready(page).first().waitFor();
    expect(await main()).toContain(to);
  });

  installed('Abgelaufene Anmeldung: Der Start führt zur Anmeldung und dreht sich nicht im Kreis', async ({ page, proxy, open }) => {
    proxy.mode.expired = 'alles';
    await open();
    await page.waitForURL(`**${LOGIN}`);
    // Angemeldet zurück: Der Proxy schickt auf die Adresse, von der er kam.
    proxy.mode.expired = null;
    await page.goto(`${proxy.url}${path}?anmelden`);
    await ready(page).first().waitFor();
    expect(new URL(page.url()).search).toBe('');
    // Lehnt der Server auch danach ab, bleibt die App stehen und sagt es.
    proxy.mode.expired = 'api';
    proxy.take();
    await open();
    await expect(page.getByRole('button', { name: 'Neu anmelden' }).first()).toBeVisible();
    await page.waitForTimeout(500);
    expect(proxy.take().paths.filter((p) => p === `${path}?anmelden`)).toHaveLength(1);
  });
}
