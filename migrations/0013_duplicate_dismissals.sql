-- Stores user-dismissed duplicate book pairs so the loose duplicate finder
-- never suggests the same pair again (canonical sorted order: book_a < book_b).
CREATE TABLE IF NOT EXISTS duplicate_dismissals (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_a     TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    book_b     TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    PRIMARY KEY (user_id, book_a, book_b)
);
