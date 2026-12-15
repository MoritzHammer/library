-- Gespeicherte Tierliste pro Nutzer: Rank-Namen und Reihenfolge der Buch-IDs je Rank (JSON).
CREATE TABLE IF NOT EXISTS tierlists (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    names      TEXT NOT NULL,
    layout     TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
