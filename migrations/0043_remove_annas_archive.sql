-- Anna's Archive entfernt: zugehörige Nacht-Jobs und die Herkunfts-Prüfsumme entfallen.
-- Bücher, Dateien und alle übrigen Jobs bleiben erhalten.

CREATE TABLE nightly_jobs_new (
    id               TEXT PRIMARY KEY,
    user_id          INTEGER REFERENCES users(id) ON DELETE CASCADE,
    kind             TEXT NOT NULL CHECK (kind IN ('epub_to_mobi_drop')),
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

INSERT INTO nightly_jobs_new
    (id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
     preferred_format, status, result_message, created_at, updated_at, completed_at)
SELECT
     id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
     preferred_format, status, result_message, created_at, updated_at, completed_at
FROM nightly_jobs
WHERE kind = 'epub_to_mobi_drop';

DROP TABLE nightly_jobs;
ALTER TABLE nightly_jobs_new RENAME TO nightly_jobs;

CREATE INDEX idx_nightly_jobs_status
    ON nightly_jobs(status, created_at ASC);

ALTER TABLE books DROP COLUMN annas_md5;
