// Fake-Server für „Gemeinsam lesen“ in den E2E-Tests (spiegelt src/circle/group_reads.rs).

export const ME = { id: 1, username: 'tester', display_name: 'Tester' };
const ANNA = { id: 2, username: 'anna', display_name: 'Anna' };

export function seed() {
  return {
    nextId: 10,
    rounds: [
      {
        id: 1, owner: ME, title: 'Dune', authors: ['Frank Herbert'], isbn13: '9780441172719', page_count: 400,
        target_date: null, note: 'Bitte bis Kapitel 5.', status: 'active', created_at: '2026-12-01T10:00:00Z',
        members: [
          { user: ME, state: 'accepted', progress: 20, book_id: null },
          { user: ANNA, state: 'accepted', progress: 70, book_id: null },
        ],
        comments: [
          { id: 1, user: ANNA, progress: 62, body: 'Der Verrat kommt!', created_at: '2026-12-02T09:00:00Z' },
          { id: 2, user: ME, progress: 20, body: 'Bin noch am Anfang.', created_at: '2026-12-02T08:00:00Z' },
        ],
      },
      {
        id: 2, owner: ANNA, title: 'Die Hand des Diebes', authors: ['Ellen Kushner'], isbn13: null, page_count: null,
        target_date: '2099-03-01', note: 'Geheime Notiz', status: 'active', created_at: '2026-12-03T10:00:00Z',
        members: [
          { user: ANNA, state: 'accepted', progress: 10, book_id: null },
          { user: ME, state: 'invited', progress: 0, book_id: null },
        ],
        comments: [{ id: 3, user: ANNA, progress: 5, body: 'Spoiler im Verborgenen', created_at: '2026-12-03T11:00:00Z' }],
      },
    ],
  };
}

export async function installReadsFake(page, data = seed()) {
  let viewer = ME;
  const memberOf = (r, u) => r.members.find((m) => m.user.id === u.id);
  const progressOf = (r, u) => {
    const m = memberOf(r, u);
    return m && m.state === 'accepted' ? m.progress : null;
  };
  const finished = (r, u) => (progressOf(r, u) ?? 0) >= 100;
  const who = (u) => ({ user_id: u.id, username: u.username, display_name: u.display_name });

  const listItem = (r) => {
    const mine = memberOf(r, viewer);
    const myState = r.owner.id === viewer.id ? 'owner' : (mine ? mine.state : 'invited');
    return {
      id: r.id, title: r.title, authors: r.authors, owner_id: r.owner.id, owner_username: r.owner.username,
      owner_display_name: r.owner.display_name, my_state: myState, status: r.status, target_date: r.target_date,
      page_count: r.page_count, my_book_id: null, my_book_has_cover: false, my_book_cover_version: 0,
      my_progress_percent: myState === 'invited' ? null : progressOf(r, viewer),
      members: myState === 'invited' ? [] : r.members.filter((m) => m.state === 'accepted').map((m) => ({
        user_id: m.user.id, username: m.user.username, display_name: m.user.display_name,
        progress_percent: m.progress, finished: m.progress >= 100, is_owner: m.user.id === r.owner.id, is_me: m.user.id === viewer.id,
      })),
      created_at: r.created_at,
    };
  };

  const commentOut = (r, c) => {
    const own = c.user.id === viewer.id;
    const visible = own || finished(r, viewer) || (progressOf(r, viewer) ?? -1) >= c.progress;
    const out = {
      id: c.id, user_id: c.user.id, username: c.user.username, display_name: c.user.display_name,
      progress_percent: c.progress, created_at: c.created_at, is_own: own,
      can_delete: own || r.owner.id === viewer.id, hidden: !visible,
    };
    if (visible) out.body = c.body;
    return out;
  };

  const detailOut = (r) => {
    const mine = memberOf(r, viewer);
    const isOwner = r.owner.id === viewer.id;
    if (!isOwner && (!mine || mine.state === 'invited')) {
      return {
        round: { id: r.id, title: r.title, authors: [], isbn13: null, page_count: null, target_date: null, note: null,
          status: r.status, owner_id: r.owner.id, owner_username: r.owner.username, owner_display_name: r.owner.display_name,
          created_at: r.created_at, ended_at: null },
        viewer: { state: 'invited', my_progress_percent: null, my_book_id: null, can_write: false },
        members: [], comments: [],
      };
    }
    return {
      round: { id: r.id, title: r.title, authors: r.authors, isbn13: r.isbn13, page_count: r.page_count,
        target_date: r.target_date, note: r.note, status: r.status, owner_id: r.owner.id, owner_username: r.owner.username,
        owner_display_name: r.owner.display_name, created_at: r.created_at, ended_at: null },
      viewer: { state: isOwner ? 'owner' : 'accepted', my_progress_percent: progressOf(r, viewer), my_book_id: null,
        can_write: r.status === 'active' },
      members: r.members.filter((m) => m.state === 'accepted').map((m) => ({
        user_id: m.user.id, username: m.user.username, display_name: m.user.display_name,
        progress_percent: m.progress, finished: m.progress >= 100, is_owner: m.user.id === r.owner.id, is_me: m.user.id === viewer.id,
      })),
      comments: r.comments.map((c) => commentOut(r, c)),
    };
  };

  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const notFound = (route) => json(route, { message: 'Nicht gefunden.' }, 404);

  await page.route('**/api/circle/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api\/circle/, '');
    const method = req.method();
    const body = req.postDataJSON?.() ?? {};

    if (path === '/members' && method === 'GET') return json(route, [who(ANNA)].map((u) => ({
      ...who(u), is_following: false, catalog_mode: 'metadata', share_reading_status: false,
      share_ratings: false, share_quotes: false, share_wishlist: false, book_count: 0, currently_reading: null,
    })));
    if (path === '/feed') return json(route, { items: [], next_cursor: null });
    if (path === '/requests') return json(route, { incoming: [], outgoing: [], unread_count: 0 });
    if (path === '/settings') return json(route, { catalog_mode: 'metadata', share_reading_status: false, share_ratings: false, share_quotes: false, share_wishlist: false });
    if (path === '/stream') return notFound(route);

    if (path === '/reads' && method === 'GET') {
      const visible = data.rounds.filter((r) => r.owner.id === viewer.id || memberOf(r, viewer));
      return json(route, visible.map(listItem));
    }
    if (path === '/reads' && method === 'POST') {
      const r = {
        id: data.nextId++, owner: viewer, title: body.title || 'Ohne Titel', authors: body.authors || [],
        isbn13: body.isbn13 || null, page_count: body.page_count ?? null, target_date: body.target_date || null,
        note: body.note || null, status: 'active', created_at: '2026-12-17T10:00:00Z',
        members: [{ user: viewer, state: 'accepted', progress: 0, book_id: null }], comments: [],
      };
      data.rounds.push(r);
      return json(route, detailOut(r), 201);
    }

    const m = path.match(/^\/reads\/(\d+)(\/.*)?$/);
    if (!m) return notFound(route);
    const r = data.rounds.find((x) => x.id === Number(m[1]));
    if (!r) return notFound(route);
    const sub = m[2] || '';

    if (sub === '' && method === 'GET') {
      if (!(r.owner.id === viewer.id || memberOf(r, viewer))) return notFound(route);
      return json(route, detailOut(r));
    }
    if (!(r.owner.id === viewer.id || memberOf(r, viewer))) return notFound(route);

    if (sub === '/suggestions') return json(route, []);
    if (sub === '/invite' && method === 'POST') {
      r.members.push({ user: ANNA, state: 'invited', progress: 0, book_id: null });
      return json(route, detailOut(r));
    }
    if (sub === '/accept' && method === 'POST') {
      const mine = memberOf(r, viewer);
      mine.state = 'accepted';
      mine.progress = body.progress_percent ?? 0;
      return json(route, detailOut(r));
    }
    if (sub === '/progress' && method === 'PUT') {
      const mine = memberOf(r, viewer);
      mine.progress = body.progress_percent ?? 0;
      return json(route, detailOut(r));
    }
    if (sub === '/membership' && method === 'DELETE') {
      r.members = r.members.filter((x) => x.user.id !== viewer.id);
      return route.fulfill({ status: 204, body: '' });
    }
    if (sub === '/end' && method === 'POST') {
      r.status = 'ended';
      return json(route, detailOut(r));
    }
    if (sub === '/comments' && method === 'POST') {
      const mine = memberOf(r, viewer);
      const c = {
        id: data.nextId++, user: viewer, progress: body.progress_percent ?? mine?.progress ?? 0,
        body: body.body, created_at: '2026-12-17T10:05:00Z',
      };
      r.comments.push(c);
      return json(route, commentOut(r, c), 201);
    }
    const cm = sub.match(/^\/comments\/(\d+)(\/reveal)?$/);
    if (cm) {
      const c = r.comments.find((x) => x.id === Number(cm[1]));
      if (!c) return notFound(route);
      if (cm[2] && method === 'POST') return json(route, { ...commentOut(r, c), hidden: false, body: c.body });
      if (method === 'DELETE') {
        r.comments = r.comments.filter((x) => x.id !== c.id);
        return route.fulfill({ status: 204, body: '' });
      }
    }
    return notFound(route);
  });
  return { data, setViewer: (u) => { viewer = u; } };
}

