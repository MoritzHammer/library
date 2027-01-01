// Beantwortet /api/* mit Fixtures. Unbekannte Endpunkte liefern 404,
// damit fehlende Mocks im Test sichtbar werden statt still zu passieren.
import * as fx from './fixtures.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

// Bestenlisten (T65): Antwortformen wie in src/booklists.rs. Zustand (Import, Wunschliste) je Test.
export const BL_LISTS = [
  { id: 'test-list', title: 'Testliste', source_label: 'Test', source_url: 'https://example.invalid/', language: 'de', ranked: true, pending: false, entries: [
    { rank: 1, title: 'Probebuch Eins', author: 'Kim Beispiel', year: 1950, isbn13: null },
    { rank: 2, title: 'Probebuch Zwei', author: 'Kim Beispiel', year: 1951, isbn13: null },
    { rank: 3, title: 'Probebuch Drei', author: 'Lee Muster', year: 1952, isbn13: null },
  ] },
  { id: 'unsort', title: 'Ungeordnete Liste', source_label: 'Test', source_url: 'https://example.invalid/', language: 'de', ranked: false, pending: false, entries: [
    { rank: null, title: 'Ohne Rang Eins', author: 'Kim Beispiel', year: 1960, isbn13: null },
    { rank: null, title: 'Ohne Rang Zwei', author: 'Lee Muster', year: 1961, isbn13: null },
  ] },
  { id: 'folgt', title: 'Liste folgt', source_label: 'Test', source_url: 'https://example.invalid/', language: 'de', ranked: true, pending: true, entries: [] },
];

export async function mockApi(page, { unknown = [], tagsFail = false } = {}) {
  // Zustand der Tags (pro Test neu): Tags und Zuordnungen je Buch-ID.
  const store = {
    tags: [], bookTags: {}, seq: 0, widgetLayout: null, widgetKey: null, works: { of: {}, rejected: [] },
    // Bestenlisten: Schlüssel „Liste:Index“ -> Buch-ID (Import oder Wunschbuch); Teilen je Buch-ID.
    bl: { imported: {}, wish: {} },
    created: {},
    shares: {},
    // Lese-Timer: ein laufender Timer oder null; `timerStops` sammelt die Stopp-Anfragen.
    timer: null, timerStops: [],
    // Leseliste zum Jahresziel: Jahr -> Buch-IDs in Reihenfolge.
    goalBooks: {},
    quickKey: null,
  };
  const blSummary = (l) => ({
    id: l.id, title: l.title, source_label: l.source_label, source_url: l.source_url, language: l.language,
    ranked: l.ranked, pending: l.pending, count: l.entries.length,
    owned_count: l.entries.filter((_, i) => store.bl.imported[`${l.id}:${i}`]).length,
  });
  const blEntry = (l, i) => {
    const e = l.entries[i];
    const key = `${l.id}:${i}`;
    return {
      rank: l.ranked ? e.rank : null, title: e.title, author: e.author, year: e.year, isbn13: e.isbn13,
      owned_book_id: store.bl.imported[key] || null,
      on_wishlist: Boolean(store.bl.wish[key]),
      wishlist_book_id: store.bl.wish[key] || null,
    };
  };
  const blFind = (id) => BL_LISTS.find((l) => l.id === id);
  const tagOut = (t) => ({
    id: t.id,
    name: t.name,
    color: t.color,
    book_count: Object.values(store.bookTags).filter((ids) => ids.includes(t.id)).length,
    created_at: '2026-01-01T10:00:00Z',
  });
  const bookTagsOut = (bookId) => store.tags
    .filter((t) => (store.bookTags[bookId] || []).includes(t.id))
    .map((t) => ({ id: t.id, name: t.name, color: t.color }));
  const goalBooksOut = (y) => (store.goalBooks[y] || [])
    .map((id) => fx.appBooks.find((b) => b.id === id))
    .filter(Boolean)
    .map((b) => ({
      book_id: b.id, title: b.title, authors: b.authors, page_count: b.page_count,
      has_cover: false, cover_version: 0, status: b.status, finished_at: b.finished_at,
      done: b.status === 'read' && String(b.finished_at || '').startsWith(String(y)),
    }));
  const validName = (raw) => String(raw || '').trim();
  const validColor = (raw) => /^#[0-9a-fA-F]{6}$/.test(String(raw || ''));

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    let m = null;
    if (p === '/api/tags' || p.startsWith('/api/tags/')) {
      if (tagsFail) return json(route, { message: 'Tags nicht verfügbar' }, 500);
      if (p === '/api/tags' && method === 'GET') return json(route, store.tags.map(tagOut));
      if (p === '/api/tags' && method === 'POST') {
        const body = route.request().postDataJSON();
        const name = validName(body.name);
        if (!name || name.length > 40) return json(route, { message: 'Der Tag-Name muss zwischen 1 und 40 Zeichen lang sein.' }, 400);
        if (!validColor(body.color)) return json(route, { message: 'Die Farbe muss im Format #RRGGBB angegeben werden.' }, 400);
        if (store.tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) {
          return json(route, { message: 'Ein Tag mit diesem Namen existiert bereits.' }, 400);
        }
        const tag = { id: `t${++store.seq}`, name, color: body.color.toLowerCase() };
        store.tags.push(tag);
        return json(route, tagOut(tag), 201);
      }
      m = p.match(/^\/api\/tags\/([^/]+)$/);
      const tag = m && store.tags.find((t) => t.id === m[1]);
      if (tag && method === 'PUT') {
        const body = route.request().postDataJSON();
        if (body.name !== undefined) {
          const name = validName(body.name);
          if (!name || name.length > 40) return json(route, { message: 'Der Tag-Name muss zwischen 1 und 40 Zeichen lang sein.' }, 400);
          if (store.tags.some((t) => t !== tag && t.name.toLowerCase() === name.toLowerCase())) {
            return json(route, { message: 'Ein Tag mit diesem Namen existiert bereits.' }, 400);
          }
          tag.name = name;
        }
        if (body.color !== undefined) {
          if (!validColor(body.color)) return json(route, { message: 'Die Farbe muss im Format #RRGGBB angegeben werden.' }, 400);
          tag.color = body.color.toLowerCase();
        }
        return json(route, tagOut(tag));
      }
      if (tag && method === 'DELETE') {
        store.tags = store.tags.filter((t) => t !== tag);
        for (const id of Object.keys(store.bookTags)) store.bookTags[id] = store.bookTags[id].filter((x) => x !== tag.id);
        return route.fulfill({ status: 204, body: '' });
      }
      return json(route, { message: 'nicht gefunden' }, 404);
    }
    m = p.match(/^\/api\/books\/([^/]+)\/tags$/);
    if (m && method === 'PUT') {
      const body = route.request().postDataJSON();
      const ids = body.tag_ids || [];
      if (ids.some((id) => !store.tags.some((t) => t.id === id))) {
        return json(route, { message: 'Mindestens ein Tag existiert nicht oder gehört nicht dir.' }, 400);
      }
      store.bookTags[m[1]] = [...new Set(ids)];
      return json(route, bookTagsOut(m[1]));
    }
    // Werke (T16): Gruppen je Buch-ID, Vorschläge nur bei gleichem Titel und Autor.
    const works = store.works;
    const cardOf = (b) => ({
      id: b.id, title: b.title, subtitle: null, authors: b.authors || [], language: b.language || null,
      formats: b.formats || [], ownership: b.ownership || 'none', status: b.status || 'unread',
      has_cover: Boolean(b.has_cover), cover_version: b.cover_version || 0,
    });
    const editionsOf = (wid) => fx.appBooks.filter((b) => works.of[b.id] === wid);
    const sizeOf = (wid) => editionsOf(wid).length;
    const worksView = (bookId) => {
      const book = fx.appBooks.find((b) => b.id === bookId);
      if (!book) return null;
      const wid = works.of[bookId];
      const suggestions = fx.appBooks
        .filter((b) => b.id !== bookId && b.title === book.title && b.authors[0] === book.authors[0])
        .filter((b) => !(wid && works.of[b.id] === wid))
        .filter((b) => !works.rejected.includes([bookId, b.id].sort().join('|')))
        .map((b) => ({ edition: cardOf(b), reason: 'Gleicher Titel und Autor' }));
      return { work_id: wid || null, editions: wid ? editionsOf(wid).map(cardOf) : [], suggestions };
    };
    // Bestenlisten: Import und Wunschliste laufen über POST /api/books (Titel-Abgleich) und PUT .../reading.
    if (p === '/api/books' && method === 'POST') {
      const body = route.request().postDataJSON();
      const id = `neu${++store.seq}`;
      store.created[id] = {
        id, title: body.title, authors: body.authors || [], formats: [], shelf_ids: [], has_cover: false,
        ownership: body.ownership || 'none', status: body.status || 'unread', tags: [],
      };
      const wish = body.ownership === 'none';
      for (const l of BL_LISTS) {
        l.entries.forEach((e, i) => {
          if (e.title !== body.title) return;
          const key = `${l.id}:${i}`;
          if (wish) store.bl.wish[key] = id;
          else { store.bl.imported[key] = id; delete store.bl.wish[key]; }
        });
      }
      return json(route, store.created[id], 201);
    }
    m = p.match(/^\/api\/books\/([^/]+)\/reading$/);
    if (m && method === 'PUT') {
      const id = decodeURIComponent(m[1]);
      for (const [key, bid] of Object.entries(store.bl.wish)) {
        if (bid === id) { store.bl.imported[key] = id; delete store.bl.wish[key]; }
      }
      return json(route, {});
    }
    // Teilen-Link (T69): aktiver Link wird wiederverwendet, Widerruf macht ihn ungültig.
    m = p.match(/^\/api\/books\/([^/]+)\/share$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      if (!store.shares[id] || store.shares[id].revoked) store.shares[id] = { token: `tok${++store.seq}Abc`, revoked: false };
      return json(route, { token: store.shares[id].token, path: `/s/${store.shares[id].token}` });
    }
    if (m && method === 'DELETE') {
      const s = store.shares[decodeURIComponent(m[1])];
      const revoked = s && !s.revoked ? 1 : 0;
      if (s) s.revoked = true;
      return json(route, { revoked });
    }
    m = p.match(/^\/api\/books\/([^/]+)\/booklists$/);
    if (m) return json(route, []);
    if (p === '/api/booklists') return json(route, BL_LISTS.map(blSummary));
    m = p.match(/^\/api\/booklists\/([^/]+)\/entries\/(\d+)$/);
    if (m) {
      const l = blFind(decodeURIComponent(m[1]));
      const i = Number(m[2]);
      if (!l || !l.entries[i]) return json(route, { message: 'nicht gefunden' }, 404);
      return json(route, { list: blSummary(l), index: i, entry: blEntry(l, i), cover_url: null, also_in: [] });
    }
    m = p.match(/^\/api\/booklists\/([^/]+)$/);
    if (m) {
      const l = blFind(decodeURIComponent(m[1]));
      if (!l) return json(route, { message: 'nicht gefunden' }, 404);
      return json(route, { ...blSummary(l), entries: l.entries.map((_, i) => blEntry(l, i)) });
    }
    // Entdecken (Empfehlungen, Buchuniversum): leere Antworten, damit die Bestenlisten-Schritte sofort erscheinen.
    if (p === '/api/discover/surprise') {
      return json(route, {
        title: 'Walden', authors: ['Henry David Thoreau'], published_year: 1854, cover_url: null, isbn13: null,
        reason: 'Aus „The best books on The Art of Living“', source: 'fivebooks', source_label: 'Five Books',
        source_url: 'https://fivebooks.com/best-books/art-living-roman-krznaric/',
      });
    }
    if (p.startsWith('/api/discover/')) {
      return json(route, { mood: 'all', favorite_authors: [], top_genres: [], from_library: [], co_readers: [] });
    }
    if (p === '/api/books') {
      return json(route, fx.appBooks.map((b) => ({
        ...b,
        tags: bookTagsOut(b.id),
        ...(works.of[b.id] ? { work_id: works.of[b.id], work_size: sizeOf(works.of[b.id]) } : {}),
      })));
    }
    m = p.match(/^\/api\/books\/([^/]+)\/editions$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (method === 'GET') {
        const view = worksView(id);
        return view ? json(route, view) : json(route, { message: 'nicht gefunden' }, 404);
      }
      if (method === 'DELETE') {
        delete works.of[id];
        return route.fulfill({ status: 204, body: '' });
      }
      if (method === 'POST') {
        const other = route.request().postDataJSON().book_id;
        const wid = works.of[id] || works.of[other] || `w${++store.seq}`;
        for (const [bid, w] of Object.entries(works.of)) if (w === works.of[other]) works.of[bid] = wid;
        works.of[id] = wid;
        works.of[other] = wid;
        return json(route, worksView(id));
      }
    }
    if (p === '/api/works/rejections' && method === 'POST') {
      const body = route.request().postDataJSON();
      works.rejected.push([body.book_a, body.book_b].sort().join('|'));
      return route.fulfill({ status: 204, body: '' });
    }
    m = p.match(/^\/api\/books\/([^/]+)$/);
    if (m && method === 'GET') {
      const book = fx.appBooks.find((b) => b.id === decodeURIComponent(m[1])) || store.created[decodeURIComponent(m[1])];
      if (!book) return json(route, { message: 'nicht gefunden' }, 404);
      return json(route, {
        ...book,
        tags: bookTagsOut(book.id),
        description: null,
        publisher: null,
        isbn10: null,
        notes: null,
        updated_at: '2026-01-01T10:00:00Z',
        internal_visibility: 'private',
        files: [],
        series_books: [],
        rating_history: [],
        sessions: [],
        quotes: [],
        suggested_by: [],
      });
    }
    if (p === '/api/public/users') return json(route, fx.publicUsers);
    if (p === '/api/public/drops') return json(route, { enabled: false, files: [], pin_required: false });
    m = p.match(/^\/api\/public\/users\/([^/]+)\/library$/);
    if (m) {
      if (m[1] === fx.publicUser.username) return json(route, fx.publicLibrary);
      if (m[1] === fx.emptyUser.username) return json(route, fx.emptyLibrary);
      if (m[1] === fx.readerUser.username) return json(route, fx.readerLibrary);
      return json(route, { message: 'nicht gefunden' }, 404);
    }
    m = p.match(/^\/api\/public\/users\/([^/]+)\/books\/([^/]+)$/);
    if (m) {
      const detail = fx.publicBookDetail(decodeURIComponent(m[2]));
      return detail ? json(route, detail) : json(route, { message: 'nicht gefunden' }, 404);
    }
    if (p === '/api/me/widgets') {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON();
        store.widgetLayout = body.layout;
        return json(route, { layout: body.layout });
      }
      return json(route, { layout: store.widgetLayout, known: [] });
    }
    if (p === '/api/me/quick-key') {
      if (method === 'POST') {
        store.quickKey = `qck_${'b'.repeat(64)}`;
        return json(route, { active: true, key: store.quickKey });
      }
      if (method === 'DELETE') {
        store.quickKey = null;
        return json(route, { active: false });
      }
      return json(route, store.quickKey ? { active: true, created_at: '2026-01-01T10:00:00Z', last_used_at: null } : { active: false });
    }
    if (p === '/api/me/widget-key') {
      if (route.request().method() === 'POST') {
        store.widgetKey = `wgt_${'a'.repeat(64)}`;
        return json(route, { active: true, key: store.widgetKey });
      }
      if (route.request().method() === 'DELETE') {
        store.widgetKey = null;
        return json(route, { active: false });
      }
      return json(route, store.widgetKey ? { active: true, created_at: '2026-12-01T10:00:00Z', last_used_at: null } : { active: false });
    }
    if (p.startsWith('/api/me/timer')) {
      const method = route.request().method();
      const body = method === 'POST' ? (route.request().postDataJSON() || {}) : {};
      const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
      const view = () => (store.timer ? { ...store.timer, server_now: nowIso() } : null);
      if (p === '/api/me/timer' && method === 'GET') return json(route, { timer: view() });
      if (p === '/api/me/timer' && method === 'DELETE') {
        store.timer = null;
        return route.fulfill({ status: 204, body: '' });
      }
      if (p === '/api/me/timer' && method === 'POST') {
        const b = fx.appBooks.find((x) => x.id === body.book_id);
        if (!b) return json(route, { message: 'nicht gefunden' }, 404);
        if (store.timer && store.timer.book_id !== b.id) {
          return json(route, {
            error: 'conflict',
            message: `Für „${store.timer.book_title}“ läuft schon ein Lese-Timer. Stoppe oder verwirf ihn zuerst.`,
            existing_id: store.timer.book_id,
          }, 409);
        }
        if (!store.timer) {
          // Der Timer läuft seit zehn Minuten (feste Vorgabe für die Tests).
          store.timer = {
            book_id: b.id, book_title: b.title,
            started_at: new Date(Date.now() - 600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
            paused: false, paused_at: null, paused_secs: 0, long_running: false,
            start_page: b.current_page ?? null, current_page: b.current_page ?? null,
            page_count: b.page_count, log_date: nowIso().slice(0, 10),
          };
        }
        return json(route, { timer: view() });
      }
      if (p === '/api/me/timer/pause' && store.timer && !store.timer.paused) {
        store.timer = { ...store.timer, paused: true, paused_at: nowIso() };
        return json(route, { timer: view() });
      }
      if (p === '/api/me/timer/resume' && store.timer?.paused) {
        store.timer = { ...store.timer, paused: false, paused_at: null, paused_secs: store.timer.paused_secs + 1 };
        return json(route, { timer: view() });
      }
      if (p === '/api/me/timer/stop') {
        if (!store.timer) return json(route, { message: 'Es läuft gerade kein Lese-Timer.' }, 400);
        const t = store.timer;
        store.timerStops.push(body);
        store.timer = null;
        const pages = body.until_page != null ? Math.max(0, body.until_page - (t.current_page ?? 0)) : 0;
        const message = pages > 0 ? `Gespeichert: ${body.minutes} Min., ${pages} Seiten.` : `Gespeichert: ${body.minutes} Min.`;
        return json(route, { book_id: t.book_id, book_title: t.book_title, minutes_read: body.minutes, pages_read: pages, message });
      }
      return json(route, { message: 'nicht gefunden' }, 404);
    }
    if (p === '/api/me') return json(route, fx.me);
    if (p === '/api/shelves') return json(route, []);
    if (p === '/api/quotes') return json(route, []);
    if (p === '/api/quotes/review') return json(route, { items: [], done_today: 0, due_total: 0, daily_limit: 5 });
    if (/^\/api\/quotes\/[^/]+\/review$/.test(p) && route.request().method() === 'POST') {
      return json(route, { stage: 1, due_on: '2026-12-20' });
    }
    if (p === '/api/stats') {
      const s = fx.statsFor(url.searchParams.get('year'));
      return json(route, { ...s, goal_books: goalBooksOut(s.goal_progress.year) });
    }
    m = p.match(/^\/api\/goals\/(\d+)\/books(?:\/([^/]+))?$/);
    if (m) {
      const y = Number(m[1]);
      const ids = store.goalBooks[y] || (store.goalBooks[y] = []);
      if (method === 'POST' && !m[2]) {
        const id = route.request().postDataJSON().book_id;
        if (!fx.appBooks.some((b) => b.id === id)) return json(route, { message: 'nicht gefunden' }, 404);
        if (!ids.includes(id)) ids.push(id);
      } else if (method === 'DELETE' && m[2]) {
        store.goalBooks[y] = ids.filter((id) => id !== decodeURIComponent(m[2]));
      }
      return json(route, goalBooksOut(y));
    }
    m = p.match(/^\/api\/books\/([^/]+)\/goal-years$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      return json(route, Object.keys(store.goalBooks).map(Number).filter((y) => store.goalBooks[y].includes(id)).sort());
    }
    if (/^\/api\/activity\/day\//.test(p)) return json(route, []);
    if (p === '/api/shelf-shares' || p === '/api/shelf-shares/auswahl') return json(route, []);
    if (p === '/api/activity') return json(route, fx.activityFor());
    m = p.match(/^\/api\/books\/([^/]+)$/);
    if (m && route.request().method() === 'GET') {
      const book = fx.appBooks.find((b) => b.id === decodeURIComponent(m[1]));
      return book ? json(route, book) : json(route, { message: 'nicht gefunden' }, 404);
    }
    unknown.push(p);
    return json(route, { message: `kein Mock für ${p}` }, 404);
  });
}
