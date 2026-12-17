// Gemeinsam lesen gegen das ECHTE Backend mit zwei Nutzern (Header-Auth). Läuft über
// playwright.multiuser.config.mjs: `MULTIUSER_PORT=4314 npx playwright test -c playwright.multiuser.config.mjs group-reads`.
import { test, expect, request as pwRequest } from 'playwright/test';

const BASE = `http://127.0.0.1:${Number(process.env.MULTIUSER_PORT || 4180)}`;

async function as(user) {
  return pwRequest.newContext({
    baseURL: BASE,
    extraHTTPHeaders: { 'Remote-User': user, 'Remote-Name': user[0].toUpperCase() + user.slice(1) },
  });
}

async function createBook(ctx, title, extra = {}) {
  const res = await ctx.post('/api/books', { data: { title, authors: ['Test Autor'], ...extra } });
  expect(res.status(), await res.text()).toBeLessThan(300);
  return (await res.json()).id;
}

test.describe('Gemeinsam lesen (echtes Backend, zwei Nutzer)', () => {
  let anna;
  let ben;
  let carl;

  test.beforeAll(async () => {
    anna = await as('anna');
    ben = await as('ben');
    carl = await as('carl');
    for (const c of [anna, ben, carl]) {
      expect((await c.get('/api/me')).ok()).toBeTruthy();
    }
    // Ben ist im Lesekreis sichtbar, Carl bleibt privat.
    const s = await ben.put('/api/circle/settings', {
      data: { catalog_mode: 'metadata', share_reading_status: false, share_ratings: false, share_quotes: false, share_wishlist: false },
    });
    expect(s.status(), await s.text()).toBeLessThan(300);
  });

  test.afterAll(async () => {
    await anna?.dispose();
    await ben?.dispose();
    await carl?.dispose();
  });

  test('Einladen, Annehmen, Kommentar mit Spoilerschutz, Verlassen', async () => {
    // Anna legt eine Runde aus einem eigenen Buch an.
    const bookId = await createBook(anna, 'Dune', { isbn13: '9780441172719', page_count: 400 });
    const created = await anna.post('/api/circle/reads', { data: { book_id: bookId, note: 'Kapitel 1 bis 3' } });
    expect(created.status(), await created.text()).toBe(201);
    const round = await created.json();
    const rid = round.round.id;
    expect(round.round.title).toBe('Dune');
    expect(round.round.page_count).toBe(400);

    // Carl ist nicht eingeladen: 404 für Detail, Annahme und Kommentare.
    expect((await carl.get(`/api/circle/reads/${rid}`)).status()).toBe(404);
    expect((await carl.post(`/api/circle/reads/${rid}/accept`, { data: {} })).status()).toBe(404);
    expect(await (await carl.get('/api/circle/reads')).json()).toEqual([]);

    // Carl ist nicht sichtbar, daher darf Anna ihn nicht einladen.
    // Unsichtbare oder unbekannte Nutzer ergeben 404 (gleiche Regel wie die Mitgliederliste).
    expect((await anna.post(`/api/circle/reads/${rid}/invite`, { data: { user_id: 99999 } })).status()).toBe(404);

    // Ben einladen: Ben sieht nur die Einladung.
    const benId = (await (await anna.get('/api/circle/members')).json()).find((m) => m.username === 'ben').user_id;
    const inv = await anna.post(`/api/circle/reads/${rid}/invite`, { data: { user_id: benId } });
    expect(inv.status(), await inv.text()).toBeLessThan(300);
    const invitedView = await (await ben.get(`/api/circle/reads/${rid}`)).json();
    expect(invitedView.viewer.state).toBe('invited');
    expect(invitedView.members).toEqual([]);
    expect(invitedView.comments).toEqual([]);
    expect(invitedView.round.note ?? null).toBeNull();

    // Annahme mit Prozent, Anna kommentiert bei 60 %.
    const acc = await ben.post(`/api/circle/reads/${rid}/accept`, { data: { progress_percent: 20 } });
    expect(acc.status(), await acc.text()).toBeLessThan(300);
    const c = await anna.post(`/api/circle/reads/${rid}/comments`, { data: { body: 'Geheimer Plot-Twist', progress_percent: 60 } });
    expect(c.status(), await c.text()).toBe(201);
    const commentId = (await c.json()).id;

    // Ben bei 20 %: Kommentartext fehlt im JSON, nicht nur im Rendering.
    const benView = await (await ben.get(`/api/circle/reads/${rid}`)).json();
    const hidden = benView.comments.find((x) => x.id === commentId);
    expect(hidden.hidden).toBe(true);
    expect(hidden).not.toHaveProperty('body');
    expect(JSON.stringify(benView)).not.toContain('Geheimer Plot-Twist');

    // Ben nennt Fortschritt, Text wird sichtbar; aufdecken liefert genau diesen Text.
    const up = await ben.put(`/api/circle/reads/${rid}/progress`, { data: { book_id: null, progress_percent: 60 } });
    expect(up.status(), await up.text()).toBeLessThan(300);
    const benView2 = await (await ben.get(`/api/circle/reads/${rid}`)).json();
    expect(benView2.comments.find((x) => x.id === commentId).body).toBe('Geheimer Plot-Twist');

    // Anna sieht Bens Prozentwert, aber keine Buch-ID.
    const annaView = await (await anna.get(`/api/circle/reads/${rid}`)).json();
    const benMember = annaView.members.find((m) => m.username === 'ben');
    expect(benMember.progress_percent).toBe(60);
    expect(JSON.stringify(annaView.members)).not.toContain('book_id');

    // Verlassen entfernt den Fortschritt sofort.
    const left = await ben.delete(`/api/circle/reads/${rid}/membership`);
    expect(left.status()).toBe(204);
    expect((await ben.get(`/api/circle/reads/${rid}`)).status()).toBe(404);
    const afterLeave = await (await anna.get(`/api/circle/reads/${rid}`)).json();
    expect(afterLeave.members.find((m) => m.username === 'ben')).toBeUndefined();
  });

  test('Ersteller löscht Runde, fremde Löschung ist abgelehnt', async () => {
    const created = await anna.post('/api/circle/reads', { data: { title: 'Hyperion', authors: ['Dan Simmons'] } });
    const rid = (await created.json()).round.id;
    expect((await ben.delete(`/api/circle/reads/${rid}`)).status()).toBe(404);
    expect((await anna.delete(`/api/circle/reads/${rid}`)).status()).toBe(204);
    expect((await anna.get(`/api/circle/reads/${rid}`)).status()).toBe(404);
  });
});
