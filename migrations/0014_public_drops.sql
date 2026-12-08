-- Public E-Book Drop-Box & Multi-Book Requests (strictly isolated from main library).
-- Visitors on the public start page (without selecting a user) can request multiple
-- books (title + author) and download admin-provided files individually or as a ZIP.

CREATE TABLE IF NOT EXISTS public_book_requests (
    id             TEXT PRIMARY KEY,
    requester_name TEXT,
    title          TEXT NOT NULL,
    author         TEXT,
    note           TEXT,
    status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fulfilled', 'dismissed')),
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_public_book_requests_status
    ON public_book_requests(status, created_at DESC);

CREATE TABLE IF NOT EXISTS public_drop_files (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    author        TEXT,
    format        TEXT NOT NULL,
    is_mobi       INTEGER NOT NULL DEFAULT 0,
    original_name TEXT NOT NULL,
    storage_path  TEXT NOT NULL,
    file_size     INTEGER NOT NULL DEFAULT 0,
    uploaded_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_public_drop_files_created
    ON public_drop_files(created_at DESC);
