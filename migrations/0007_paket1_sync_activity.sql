-- Paket 1: Per-user OPDS/KOSync token + reading activity log (powers Dashboard Quick-Action, Heatmap & Streaks).

ALTER TABLE users ADD COLUMN sync_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_sync_token ON users(sync_token) WHERE sync_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS reading_logs (
    id           TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id      TEXT REFERENCES books(id) ON DELETE SET NULL,
    log_date     TEXT NOT NULL,
    pages_read   INTEGER NOT NULL DEFAULT 0,
    minutes_read INTEGER NOT NULL DEFAULT 0,
    source       TEXT NOT NULL DEFAULT 'manual',
    note         TEXT,
    created_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reading_logs_user_date ON reading_logs(user_id, log_date);
CREATE INDEX IF NOT EXISTS idx_reading_logs_user_book ON reading_logs(user_id, book_id);
