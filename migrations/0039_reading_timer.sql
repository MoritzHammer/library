-- Lese-Timer (T86-Erweiterung): genau ein laufender Timer je Nutzer, serverseitig gespeichert.
-- Beim Stoppen entsteht ein Eintrag in reading_logs (source 'timer'); die Zeile wird dann gelöscht.

CREATE TABLE IF NOT EXISTS reading_timers (
    user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    book_id      TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    started_at   TEXT NOT NULL,
    paused_secs  INTEGER NOT NULL DEFAULT 0,
    paused_at    TEXT,
    start_page   INTEGER,
    log_date     TEXT NOT NULL
);
