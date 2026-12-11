// Beantwortet /api/* mit Fixtures. Unbekannte Endpunkte liefern 404,
// damit fehlende Mocks im Test sichtbar werden statt still zu passieren.
import * as fx from './fixtures.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

export async function mockApi(page, { unknown = [] } = {}) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === '/api/public/users') return json(route, fx.publicUsers);
    if (p === '/api/public/drops') return json(route, { enabled: false, files: [], pin_required: false });
    let m = p.match(/^\/api\/public\/users\/([^/]+)\/library$/);
    if (m) return m[1] === fx.publicUser.username ? json(route, fx.publicLibrary) : json(route, { message: 'nicht gefunden' }, 404);
    m = p.match(/^\/api\/public\/users\/([^/]+)\/books\/([^/]+)$/);
    if (m) {
      const detail = fx.publicBookDetail(decodeURIComponent(m[2]));
      return detail ? json(route, detail) : json(route, { message: 'nicht gefunden' }, 404);
    }
    if (p === '/api/me') return json(route, fx.me);
    if (p === '/api/books') return json(route, fx.appBooks);
    if (p === '/api/shelves') return json(route, []);
    if (p === '/api/quotes') return json(route, []);
    if (p === '/api/stats') return json(route, fx.statsFor(url.searchParams.get('year')));
    if (p === '/api/activity') return json(route, fx.activityFor());
    unknown.push(p);
    return json(route, { message: `kein Mock für ${p}` }, 404);
  });
}
