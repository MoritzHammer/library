-- Interne Bibliotheks-Kreise & Sharing (#/circle):
-- Granulare Sharing-Einstellungen, Folgen-Beziehungen, Buch-Sichtbarkeit,
-- interne Buch-/Leihanfragen, Activity-Feed und Benachrichtigungen.

CREATE TABLE IF NOT EXISTS user_sharing_settings (
    user_id              INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    catalog_mode         TEXT    NOT NULL DEFAULT 'private' CHECK (catalog_mode IN ('private', 'metadata', 'direct_clone')),
    share_reading_status INTEGER NOT NULL DEFAULT 0 CHECK (share_reading_status IN (0, 1)),
    share_ratings        INTEGER NOT NULL DEFAULT 0 CHECK (share_ratings IN (0, 1)),
    share_quotes         INTEGER NOT NULL DEFAULT 0 CHECK (share_quotes IN (0, 1)),
    share_wishlist       INTEGER NOT NULL DEFAULT 0 CHECK (share_wishlist IN (0, 1)),
    updated_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS user_follows (
    follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (follower_id, followee_id),
    CHECK (follower_id != followee_id)
);

CREATE INDEX IF NOT EXISTS idx_user_follows_followee ON user_follows(followee_id);

ALTER TABLE books ADD COLUMN internal_visibility TEXT NOT NULL DEFAULT 'inherit' CHECK (internal_visibility IN ('inherit', 'private', 'internal'));
ALTER TABLE books ADD COLUMN cloned_from_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE books ADD COLUMN cloned_from_book_id TEXT REFERENCES books(id) ON DELETE SET NULL;

ALTER TABLE book_quotes ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0 CHECK (is_shared IN (0, 1));

CREATE TABLE IF NOT EXISTS internal_requests (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id      TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    request_type TEXT    NOT NULL CHECK (request_type IN ('ebook_copy', 'physical_loan')),
    status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'returned')),
    note         TEXT,
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    resolved_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_internal_requests_owner ON internal_requests(owner_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_internal_requests_requester ON internal_requests(requester_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_internal_requests_book ON internal_requests(book_id);

CREATE TABLE IF NOT EXISTS activity_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type   TEXT    NOT NULL CHECK (event_type IN ('started', 'finished', 'rated', 'quoted', 'added')),
    book_id      TEXT    REFERENCES books(id) ON DELETE SET NULL,
    quote_id     TEXT    REFERENCES book_quotes(id) ON DELETE SET NULL,
    payload_json TEXT    NOT NULL,
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_activity_events_actor ON activity_events(actor_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_activity_events_book ON activity_events(book_id);

CREATE TABLE IF NOT EXISTS notifications (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT    NOT NULL CHECK (kind IN ('request_received', 'request_approved', 'request_declined', 'request_returned')),
    reference_id INTEGER NOT NULL,
    read_at      TEXT,
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, read_at, created_at DESC);
