-- Extended features inspired by BookLore, Tome, Jelu, Stump and Shelfmark:
-- reading progress (current page & EPUB chapter), yearly reading goals, custom shelves.

ALTER TABLE reading_states ADD COLUMN current_page INTEGER CHECK (current_page IS NULL OR current_page >= 0);
ALTER TABLE reading_states ADD COLUMN current_chapter INTEGER CHECK (current_chapter IS NULL OR current_chapter >= 0);

CREATE TABLE reading_goals (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year         INTEGER NOT NULL,
    target_books INTEGER CHECK (target_books IS NULL OR target_books >= 0),
    target_pages INTEGER CHECK (target_pages IS NULL OR target_pages >= 0),
    updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (user_id, year)
);

CREATE TABLE shelves (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    color      TEXT NOT NULL DEFAULT 'ink' CHECK (color IN ('ink', 'red', 'blue', 'yellow', 'green')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (user_id, name COLLATE NOCASE)
);

CREATE TABLE shelf_books (
    shelf_id TEXT NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
    book_id  TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (shelf_id, book_id)
);

CREATE INDEX idx_shelf_books_book ON shelf_books(book_id);
