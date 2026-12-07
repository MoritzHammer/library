-- Paket 6: Append-only KOSync history for multi-device progress timeline,
-- automatic reading session detection, and last active device display.

CREATE TABLE IF NOT EXISTS koreader_sync_history (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document TEXT NOT NULL,
    book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
    percentage REAL NOT NULL,
    page_estimate INTEGER,
    device TEXT NOT NULL DEFAULT '',
    timestamp INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ko_hist_user_book ON koreader_sync_history(user_id, book_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_ko_hist_user_doc ON koreader_sync_history(user_id, document, timestamp);
