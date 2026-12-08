-- Key-value app settings (nightly schedule time, drop-box TTL, backup retention)
-- and sequential nightly background job queue (EPUB->MOBI conversion & Anna's Archive fetches).

CREATE TABLE IF NOT EXISTS app_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nightly_jobs (
    id               TEXT PRIMARY KEY,
    user_id          INTEGER REFERENCES users(id) ON DELETE CASCADE,
    kind             TEXT NOT NULL CHECK (kind IN ('epub_to_mobi_drop', 'annas_to_drop', 'annas_to_library')),
    book_id          TEXT REFERENCES books(id) ON DELETE CASCADE,
    request_id       TEXT REFERENCES public_book_requests(id) ON DELETE SET NULL,
    query_title      TEXT,
    query_author     TEXT,
    query_isbn       TEXT,
    preferred_format TEXT NOT NULL DEFAULT 'mobi',
    status           TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    result_message   TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    completed_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_nightly_jobs_status
    ON nightly_jobs(status, created_at ASC);
