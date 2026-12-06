-- Features v3:
-- 1. Library due date (Bücherei Leihfrist) & physical lending tracker (Verliehen an) on reading_states
-- 2. Re-read reading sessions (Lesedurchgänge)
-- 3. Book quotes & favorite quotes (Zitate & Lieblingszitate)
-- 4. Public wishlist gift reservations (spoiler-free for owner)
-- 5. Integrated RSS book blog feeds & items

ALTER TABLE reading_states ADD COLUMN library_due_at TEXT;
ALTER TABLE reading_states ADD COLUMN lent_to TEXT;
ALTER TABLE reading_states ADD COLUMN lent_at TEXT;

CREATE TABLE reading_sessions (
    id          TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id     TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    started_at  TEXT,
    finished_at TEXT,
    rating      INTEGER CHECK (rating IS NULL OR rating BETWEEN 2 AND 10),
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX idx_reading_sessions_user_book ON reading_sessions(user_id, book_id, created_at DESC);
CREATE INDEX idx_reading_sessions_finished  ON reading_sessions(user_id, finished_at);

-- Seed initial session for already-finished books so re-reads build cleanly on history.
INSERT INTO reading_sessions (id, user_id, book_id, started_at, finished_at, rating, notes, created_at)
SELECT
    'rs_' || lower(hex(randomblob(8))),
    user_id,
    book_id,
    started_at,
    finished_at,
    rating,
    NULL,
    COALESCE(finished_at || 'T12:00:00Z', updated_at)
FROM reading_states
WHERE status = 'read';

CREATE TABLE book_quotes (
    id          TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id     TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    quote_text  TEXT    NOT NULL,
    page_ref    TEXT,
    note        TEXT,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX idx_book_quotes_user_book ON book_quotes(user_id, book_id, created_at DESC);
CREATE INDEX idx_book_quotes_user_fav  ON book_quotes(user_id, is_favorite DESC, created_at DESC);

CREATE TABLE wishlist_reservations (
    id               TEXT PRIMARY KEY,
    owner_user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id          TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    reserved_by_name TEXT,
    note             TEXT,
    cancel_token     TEXT    NOT NULL,
    created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE(owner_user_id, book_id)
);

CREATE INDEX idx_wishlist_res_owner ON wishlist_reservations(owner_user_id, book_id);

CREATE TABLE rss_feeds (
    id              TEXT PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title           TEXT    NOT NULL,
    url             TEXT    NOT NULL,
    site_url        TEXT,
    category        TEXT,
    last_fetched_at TEXT,
    last_error      TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE(user_id, url)
);

CREATE TABLE rss_items (
    id           TEXT PRIMARY KEY,
    feed_id      TEXT NOT NULL REFERENCES rss_feeds(id) ON DELETE CASCADE,
    guid         TEXT NOT NULL,
    title        TEXT NOT NULL,
    link         TEXT NOT NULL,
    summary      TEXT,
    published_at TEXT,
    book_hint    TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE(feed_id, guid)
);

CREATE INDEX idx_rss_items_feed_pub ON rss_items(feed_id, published_at DESC, created_at DESC);
