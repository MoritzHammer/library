// Kopie aus dem Bauhaus-Kit 0.10.1 (tools/start.mjs). Kommt mit dem nächsten Einspielen des Kits als kit/start.mjs, dann hier löschen.
// Misst in den Browser-Tests, wie schnell die App startet, und bricht ab, wenn sie über die Grenzen kommt.
// In tests/e2e/app.spec.mjs: startTests(test, expect, { ready: (page) => page.locator('…') });
import { request, createServer } from 'node:http';

/** Wartezeit je Anfrage wie im Mobilfunk. Ohne sie fällt auf dem eigenen Rechner nicht auf, wie viele Wege der Start braucht. */
const DELAY_MS = 60;
/** Erster Start: nichts gespeichert. Wieder öffnen: Service Worker und Speicher sind da. */
export const LIMITS = {
  first: { ms: 2500, requests: 80, kb: 400 },
  again: { ms: 2000, requests: 80, kb: 50 },
};

/** Stellt sich zwischen Browser und App, verzögert jede Antwort und zählt mit. */
async function slowProxy(target) {
  const { hostname, port } = new URL(target);
  const seen = { requests: 0, bytes: 0 };
  const server = createServer((req, res) => {
    const up = request({ hostname, port, path: req.url, method: req.method, headers: req.headers }, (answer) => {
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
    take() { const now = { ...seen }; seen.requests = 0; seen.bytes = 0; return now; },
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
 */
export function startTests(test, expect, { ready, path = '/', limits = {} }) {
  test('Startzeit: erster Start und wieder öffnen', async ({ browser, baseURL }, info) => {
    test.setTimeout(90_000);
    const proxy = await slowProxy(baseURL);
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
}
