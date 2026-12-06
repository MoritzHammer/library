-- Multi-user public profiles, per-user physical/digital ownership,
-- default wishlist shelf flag, and visitor book suggestions.

ALTER TABLE users ADD COLUMN public_profile INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN accept_suggestions INTEGER NOT NULL DEFAULT 1;

ALTER TABLE reading_states ADD COLUMN ownership TEXT NOT NULL DEFAULT 'none'
    CHECK (ownership IN ('none', 'physical', 'digital', 'both'));

ALTER TABLE shelves ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0;

CREATE TABLE book_suggestions (
    id               TEXT PRIMARY KEY,
    target_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    suggester_name   TEXT NOT NULL,
    title            TEXT NOT NULL,
    author           TEXT,
    isbn13           TEXT,
    cover_url        TEXT,
    page_count       INTEGER CHECK (page_count IS NULL OR page_count >= 0),
    publisher        TEXT,
    published_date   TEXT,
    message          TEXT,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
    accepted_book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    resolved_at      TEXT
);

CREATE INDEX idx_suggestions_target ON book_suggestions(target_user_id, status, created_at DESC);
