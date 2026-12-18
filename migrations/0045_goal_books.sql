-- Leseliste zum Jahresziel: konkrete Bücher, die ein Nutzer in einem Jahr lesen will.
-- Erledigt ist ein Eintrag, wenn das Buch im Zieljahr beendet wurde (gleiche Definition wie goal_progress).

CREATE TABLE IF NOT EXISTS reading_goal_books (
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year     INTEGER NOT NULL,
    book_id  TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    added_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (user_id, year, book_id)
);

CREATE INDEX IF NOT EXISTS idx_reading_goal_books_book ON reading_goal_books(book_id);
