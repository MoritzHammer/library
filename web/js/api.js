// Thin API client for the Rust/Axum backend.

export class ApiError extends Error {
  constructor(message, status, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function request(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...opts,
  });
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = (data && typeof data === 'object' && data.message)
      ? data.message
      : `Anfrage fehlgeschlagen (Status ${res.status}).`;
    throw new ApiError(msg, res.status, typeof data === 'object' ? data : {});
  }
  return data;
}

export const api = {
  me: () => request('/api/me'),
  listBooks: () => request('/api/books'),
  getBook: (id) => request(`/api/books/${encodeURIComponent(id)}`),
  createBook: (payload) => request('/api/books', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  updateBook: (id, payload) => request(`/api/books/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  deleteBook: (id) => request(`/api/books/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bulkBooks: (payload) => request('/api/books/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  updateReading: (id, payload) => request(`/api/books/${encodeURIComponent(id)}/reading`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  listShelves: () => request('/api/shelves'),
  createShelf: (payload) => request('/api/shelves', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  deleteShelf: (id) => request(`/api/shelves/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  pinShelf: (id, isPinned) => request(`/api/shelves/${encodeURIComponent(id)}/pin`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ is_pinned: Boolean(isPinned) }),
  }),
  setBookShelves: (bookId, shelfIds) => request(`/api/books/${encodeURIComponent(bookId)}/shelves`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shelf_ids: shelfIds }),
  }),
  saveGoal: (year, payload) => request(`/api/goals/${encodeURIComponent(year)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  uploadBooks: (files, bookId = null) => {
    const fd = new FormData();
    for (const f of files) fd.append('file', f, f.name);
    const url = bookId ? `/api/books/${encodeURIComponent(bookId)}/files` : '/api/books/upload';
    return request(url, { method: 'POST', body: fd });
  },
  deleteFile: (bookId, fileId) => request(
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' },
  ),
  readerToc: (bookId, fileId) => request(
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/toc`,
  ),
  readerChapter: (bookId, fileId, idx) => request(
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/chapter/${idx}`,
  ),
  setCoverUrl: (bookId, url) => request(`/api/books/${encodeURIComponent(bookId)}/cover`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  }),
  uploadCover: (bookId, file) => {
    const fd = new FormData();
    fd.append('cover', file, file.name);
    return request(`/api/books/${encodeURIComponent(bookId)}/cover`, { method: 'POST', body: fd });
  },
  deleteCover: (bookId) => request(`/api/books/${encodeURIComponent(bookId)}/cover`, { method: 'DELETE' }),
  backfillCovers: () => request('/api/covers/backfill', { method: 'POST' }),
  getStats: (year, mode) => {
    const p = new URLSearchParams();
    if (year && year !== 'all') p.set('year', String(year));
    if (mode) p.set('mode', mode);
    return request(`/api/stats?${p.toString()}`);
  },
  importCsv: (file) => {
    const fd = new FormData();
    fd.append('csv', file, file.name);
    return request('/api/import/csv', { method: 'POST', body: fd });
  },
  importGoodreads: (file) => {
    const fd = new FormData();
    fd.append('csv', file, file.name);
    return request('/api/import/csv', { method: 'POST', body: fd });
  },
  scanInbox: () => request('/api/inbox/scan', { method: 'POST' }),
  searchMetadata: (params) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v && String(v).trim()) p.set(k, String(v).trim());
    }
    return request(`/api/search/metadata?${p.toString()}`);
  },
  lookupIsbn: (isbn) => request(`/api/search/isbn/${encodeURIComponent(isbn)}`),
  searchCovers: (params) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v && String(v).trim()) p.set(k, String(v).trim());
    }
    return request(`/api/search/covers?${p.toString()}`);
  },
  searchAnnas: (params) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v && String(v).trim()) p.set(k, String(v).trim());
    }
    return request(`/api/search/annas?${p.toString()}`);
  },
  importAnnas: (payload) => request('/api/search/annas/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  searchGutenberg: (params) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v && String(v).trim()) p.set(k, String(v).trim());
    }
    return request(`/api/search/gutenberg?${p.toString()}`);
  },
  importGutenberg: (payload) => request('/api/search/gutenberg/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  authorInfo: (name) => request(`/api/authors/${encodeURIComponent(name)}`),
  updateMySettings: (payload) => request('/api/me/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  listSuggestions: () => request('/api/suggestions'),
  acceptSuggestion: (id, payload) => request(`/api/suggestions/${encodeURIComponent(id)}/accept`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  dismissSuggestion: (id) => request(`/api/suggestions/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
  }),
  deleteSuggestion: (id) => request(`/api/suggestions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }),
  publicUsers: () => request('/api/public/users'),
  publicLibrary: (username) => request(`/api/public/users/${encodeURIComponent(username)}/library`),
  publicCoverUrl: (book) => `/api/public/covers/${encodeURIComponent(book.id)}?v=${book.cover_version}`,
  publicSearch: (q) => request(`/api/public/search?q=${encodeURIComponent(q)}`),
  submitSuggestion: (payload) => request('/api/public/suggestions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }),
  coverUrl: (book, thumb = true) =>
    `/api/books/${encodeURIComponent(book.id)}/cover?v=${book.cover_version}${thumb ? '&size=thumb' : ''}`,
  proxyCoverUrl: (url) => `/api/covers/proxy?url=${encodeURIComponent(url)}`,
  fileDownloadUrl: (bookId, fileId) =>
    `/api/books/${encodeURIComponent(bookId)}/files/${encodeURIComponent(fileId)}/download`,
};
