// Strikte Nutzer-Isolation: Bücher sind privat, bis der Besitzer sie ausdrücklich freigibt.
// Läuft gegen das echte Backend (siehe playwright.multiuser.config.mjs).
import { test, expect, request as pwRequest } from 'playwright/test';

const BASE = `http://127.0.0.1:${Number(process.env.MULTIUSER_PORT || 4180)}`;

async function as(user) {
  return pwRequest.newContext({
    baseURL: BASE,
    extraHTTPHeaders: { 'Remote-User': user, 'Remote-Name': user[0].toUpperCase() + user.slice(1) },
  });
}

async function createBook(ctx, title) {
  const res = await ctx.post('/api/books', { data: { title, authors: ['Test Autor'] } });
  expect(res.status(), await res.text()).toBeLessThan(300);
  return (await res.json()).id;
}

const ids = async (ctx, query = '') => (await (await ctx.get(`/api/books${query}`)).json()).map((b) => b.id);

test.describe('Strikte Isolation (Opt-in-Teilen)', () => {
  let anna;
  let ben;

  test.beforeAll(async () => {
    anna = await as('anna');
    ben = await as('ben');
    // Beide Nutzer anlegen lassen.
    expect((await anna.get('/api/me')).ok()).toBeTruthy();
    expect((await ben.get('/api/me')).ok()).toBeTruthy();
  });

  test.afterAll(async () => {
    await anna?.dispose();
    await ben?.dispose();
  });

  test('neu angelegte Bücher bleiben für andere Accounts unsichtbar', async () => {
    const id = await createBook(anna, 'Annas privates Buch');

    expect(await ids(anna)).toContain(id);
    for (const q of ['', '?scope=mine', '?scope=shared', '?scope=all']) {
      expect(await ids(ben, q), `Ben darf das Buch bei "${q}" nicht sehen`).not.toContain(id);
    }

    // Direktzugriff per ID: 404 (nicht 403), die Existenz wird nicht verraten.
    expect((await ben.get(`/api/books/${id}`)).status()).toBe(404);
    expect((await ben.get(`/api/books/${id}/cover`)).status()).toBe(404);
    expect((await ben.get(`/api/books/${id}/files/x/download`)).status()).toBe(404);
    expect((await ben.delete(`/api/books/${id}`)).status()).toBe(404);
    expect(
      (await ben.put(`/api/books/${id}/sharing`, { data: { shared: true } })).status(),
      'Ben darf fremde Bücher nicht selbst freigeben',
    ).toBe(404);
    expect((await ids(anna)), 'Das Buch ist weiterhin vorhanden').toContain(id);
  });

  test('Suche, Statistik, Empfehlungen und Zitate zeigen nur eigene Bücher', async () => {
    const id = await createBook(anna, 'Nur für Anna im Index');

    const stats = await (await ben.get('/api/stats')).json();
    expect(stats.totals.total_books).toBe(0);

    const reco = await ben.get('/api/discover/recommendations');
    expect(reco.ok()).toBeTruthy();
    expect(JSON.stringify(await reco.json())).not.toContain('Nur für Anna im Index');

    const quote = await ben.post(`/api/books/${id}/quotes`, { data: { quote_text: 'Fremdes Zitat' } });
    expect(quote.status()).toBe(404);
    const quotes = await (await ben.get('/api/quotes')).json();
    expect(JSON.stringify(quotes)).not.toContain('Fremdes Zitat');

    const search = await ben.get('/api/search/metadata?q=Nur+f%C3%BCr+Anna');
    // Selbst wenn der Anbieter nichts findet: Annas Buch darf nie als „schon vorhanden“ markiert sein.
    if (search.ok()) expect(JSON.stringify(await search.json())).not.toContain(id);
  });

  test('Freigabe ist Opt-in und nur mit Filter sichtbar; Widerruf wirkt sofort', async () => {
    const id = await createBook(anna, 'Annas geteiltes Buch');

    const shared = await anna.put(`/api/books/${id}/sharing`, { data: { shared: true } });
    expect(shared.ok(), await shared.text()).toBeTruthy();
    expect((await shared.json()).is_shared).toBe(true);

    // Standardansicht (ohne Filter) zeigt Ben weiterhin nur seine eigenen Bücher.
    expect(await ids(ben)).not.toContain(id);
    expect(await ids(ben, '?scope=mine')).not.toContain(id);
    // Mit ausdrücklichem Filter erscheint das freigegebene Buch, klar als fremd gekennzeichnet.
    const sharedList = await (await ben.get('/api/books?scope=shared')).json();
    const hit = sharedList.find((b) => b.id === id);
    expect(hit).toBeTruthy();
    expect(hit.is_mine).toBe(false);
    expect(hit.is_shared).toBe(true);
    expect(hit.owner_name).toBe('Anna');
    expect(await ids(ben, '?scope=all')).toContain(id);
    expect(await ids(ben, `?scope=all&owner=${hit.owner_id}`)).toContain(id);
    expect((await ben.get(`/api/books/${id}`)).ok()).toBeTruthy();

    // Ben darf das fremde Buch weder ändern noch löschen noch zurückziehen.
    expect((await ben.delete(`/api/books/${id}`)).status()).toBe(403);
    expect((await ben.put(`/api/books/${id}`, { data: { title: 'Gekapert', authors: [] } })).status()).toBe(403);
    expect((await ben.put(`/api/books/${id}/sharing`, { data: { shared: false } })).status()).toBe(403);

    // Annas Statistik zählt ihr Buch, Bens nicht.
    expect((await (await ben.get('/api/stats')).json()).totals.total_books).toBe(0);

    // Widerruf: sofort wieder unsichtbar.
    expect((await anna.put(`/api/books/${id}/sharing`, { data: { shared: false } })).ok()).toBeTruthy();
    expect(await ids(ben, '?scope=all')).not.toContain(id);
    expect((await ben.get(`/api/books/${id}`)).status()).toBe(404);
  });

  test('gleiche ISBN bei zwei Nutzern ist kein Duplikat', async () => {
    const payload = { title: 'Siddhartha', authors: ['Hermann Hesse'], isbn13: '9783518366820' };
    const a = await anna.post('/api/books', { data: payload });
    const b = await ben.post('/api/books', { data: payload });
    expect(a.ok(), await a.text()).toBeTruthy();
    expect(b.ok(), await b.text()).toBeTruthy();
    expect((await b.json()).id).not.toBe((await a.json()).id);
    expect((await ids(ben)).length).toBeGreaterThan(0);
  });

  test('Zitate, Entdecken und Statistik antworten für jeden Nutzer mit 200 (kein 401)', async () => {
    for (const ctx of [anna, ben]) {
      for (const path of ['/api/quotes', '/api/discover/recommendations', '/api/stats']) {
        const res = await ctx.get(path);
        expect(res.status(), `${path} muss mit gültigem Remote-User antworten`).toBe(200);
      }
    }
    // Ohne Nutzer-Header bleibt die API geschlossen (401) – für alle Endpunkte gleich.
    const anon = await pwRequest.newContext({ baseURL: BASE });
    for (const path of ['/api/books', '/api/quotes', '/api/discover/recommendations', '/api/stats']) {
      expect((await anon.get(path)).status(), path).toBe(401);
    }
    await anon.dispose();
  });
});
