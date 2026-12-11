-- Protokoll für Löschungen und Zusammenführungen im globalen Bestand (T34 / F19).
-- Bewusst ohne Fremdschlüssel auf books: Einträge müssen das gelöschte Buch überleben.
-- Nutzername wird mitgespeichert, damit der Eintrag auch nach Löschen des Nutzers lesbar bleibt.
CREATE TABLE IF NOT EXISTS audit_log (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    username   TEXT NOT NULL,
    action     TEXT NOT NULL CHECK (action IN ('book_delete', 'book_file_delete', 'book_merge')),
    book_id    TEXT NOT NULL,
    book_title TEXT,
    detail     TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
