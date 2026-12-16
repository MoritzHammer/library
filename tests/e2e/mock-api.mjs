// Beantwortet /api/* mit Fixtures. Unbekannte Endpunkte liefern 404,
// damit fehlende Mocks im Test sichtbar werden statt still zu passieren.
import * as fx from './fixtures.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

export async function mockApi(page, { unknown = [], tagsFail = false } = {}) {
  // Zustand der Tags (pro Test neu): Tags und Zuordnungen je Buch-ID.
  const store = { tags: [], bookTags: {}, seq: 0, widgetLayout: null, widgetKey: null, works: { of: {}, rejected: [] } };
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
      const book = fx.appBooks.find((b) => b.id === decodeURIComponent(m[1]));
      if (!book) return json(route, { message: 'nicht gefunden' }, 404);
      return json(route, {
        ...book,
        tags: bookTagsOut(book.id),
        description: null,
        publisher: null,
        isbn10: null,
        annas_md5: null,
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
    if (p === '/api/me') return json(route, fx.me);
    if (p === '/api/shelves') return json(route, []);
    if (p === '/api/quotes') return json(route, []);
    if (p === '/api/stats') return json(route, fx.statsFor(url.searchParams.get('year')));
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
