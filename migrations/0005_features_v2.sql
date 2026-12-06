-- Feature batch v2:
-- - public_wishlist toggle on users
-- - explicit added_at date on books (YYYY-MM-DD, sortable & editable)
-- - pinnable shelves (auto-pinning Favoriten & Kindle)
-- - extended reading_states: status 'abandoned', ownership 'library' (Bücherei / geliehen),
--   per-user is_private flag, wishlist_rank (1..10)
-- - per-book per-user rating_history table

ALTER TABLE users ADD COLUMN public_wishlist INTEGER NOT NULL DEFAULT 1;

ALTER TABLE books ADD COLUMN added_at TEXT;
UPDATE books SET added_at = substr(created_at, 1, 10) WHERE added_at IS NULL;
CREATE INDEX idx_books_added_at ON books(added_at);

ALTER TABLE shelves ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0;
UPDATE shelves SET is_pinned = 1 WHERE LOWER(TRIM(name)) IN ('favoriten', 'favorites', 'kindle');

CREATE TABLE reading_states_new (
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id         TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    status          TEXT    NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'reading', 'read', 'abandoned')),
    ownership       TEXT    NOT NULL DEFAULT 'none' CHECK (ownership IN ('none', 'physical', 'digital', 'both', 'library')),
    rating          INTEGER CHECK (rating IS NULL OR rating BETWEEN 2 AND 10),
    current_page    INTEGER CHECK (current_page IS NULL OR current_page >= 0),
    current_chapter INTEGER CHECK (current_chapter IS NULL OR current_chapter >= 0),
    started_at      TEXT,
    finished_at     TEXT,
    notes           TEXT,
    is_private      INTEGER NOT NULL DEFAULT 0,
    wishlist_rank   INTEGER CHECK (wishlist_rank IS NULL OR wishlist_rank BETWEEN 1 AND 10),
    updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (user_id, book_id)
);

INSERT INTO reading_states_new (
    user_id, book_id, status, ownership, rating, current_page, current_chapter,
    started_at, finished_at, notes, is_private, wishlist_rank, updated_at
)
SELECT user_id, book_id, status, ownership, rating, current_page, current_chapter,
       started_at, finished_at, notes, 0, NULL, updated_at
FROM reading_states;

DROP TABLE reading_states;
ALTER TABLE reading_states_new RENAME TO reading_states;

CREATE INDEX idx_reading_status   ON reading_states(user_id, status);
CREATE INDEX idx_reading_finished ON reading_states(user_id, finished_at);

CREATE TABLE rating_history (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id    TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    rating     INTEGER CHECK (rating IS NULL OR rating BETWEEN 2 AND 10),
    changed_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX idx_rating_history_user_book ON rating_history(user_id, book_id, changed_at DESC);

INSERT INTO rating_history (id, user_id, book_id, rating, changed_at)
SELECT 'init_' || user_id || '_' || book_id, user_id, book_id, rating, updated_at
FROM reading_states
WHERE rating IS NOT NULL;
