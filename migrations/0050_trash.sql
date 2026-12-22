-- Papierkorb: gelöschte und zusammengeführte Bücher lassen sich 30 Tage lang wiederherstellen.
-- snapshot enthält alle Zeilen des Buchs als JSON, die Dateien liegen unter DATA_DIR/trash/{id}/.
CREATE TABLE book_trash (
    id         TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT    NOT NULL CHECK (kind IN ('delete', 'merge')),
    book_id    TEXT    NOT NULL,
    title      TEXT    NOT NULL,
    authors    TEXT    NOT NULL DEFAULT '[]',
    -- Nur bei 'merge': das behaltene Buch. Bewusst ohne Fremdschlüssel, der Eintrag überlebt es.
    keep_id    TEXT,
    keep_title TEXT,
    file_count INTEGER NOT NULL DEFAULT 0,
    file_size  INTEGER NOT NULL DEFAULT 0,
    snapshot   TEXT    NOT NULL,
    deleted_at TEXT    NOT NULL
);
CREATE INDEX idx_book_trash_user ON book_trash(user_id, deleted_at DESC);

-- Protokoll: neue Aktionen für Wiederherstellen, endgültiges Löschen und Aufteilen.
CREATE TABLE audit_log_new (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username   TEXT NOT NULL,
    action     TEXT NOT NULL CHECK (action IN ('book_delete', 'book_file_delete', 'book_merge', 'book_restore', 'book_purge', 'book_split')),
    book_id    TEXT NOT NULL,
    book_title TEXT,
    detail     TEXT,
    created_at TEXT NOT NULL
);
INSERT INTO audit_log_new SELECT id, user_id, username, action, book_id, book_title, detail, created_at FROM audit_log ORDER BY rowid;
DROP TABLE audit_log;
ALTER TABLE audit_log_new RENAME TO audit_log;
CREATE INDEX idx_audit_log_created ON audit_log(created_at DESC);
