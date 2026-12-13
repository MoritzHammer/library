-- T24: Protokoll fuer Rueckgaengig-Aktionen (Undo) auf Buch- und Stapel-Aenderungen.

CREATE TABLE IF NOT EXISTS book_undo_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id   TEXT    NOT NULL,
    book_id    TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    field      TEXT    NOT NULL,
    old_value  TEXT,
    new_value  TEXT,
    created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_book_undo_log_user_created ON book_undo_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_book_undo_log_group ON book_undo_log(group_id);
