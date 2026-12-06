-- Initial schema for the book library.
-- Dates are stored as ISO strings: reading dates as 'YYYY-MM-DD',
-- timestamps as 'YYYY-MM-DDTHH:MM:SSZ' (UTC).

CREATE TABLE users (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    username     TEXT NOT NULL UNIQUE,
    display_name TEXT,
    email        TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Books are shared across all users. A book can exist without any file
-- (e.g. added via ISBN scan) and can hold several files (epub + mobi).
CREATE TABLE books (
    id                TEXT PRIMARY KEY,
    title             TEXT NOT NULL,
    subtitle          TEXT,
    authors           TEXT NOT NULL DEFAULT '[]',   -- JSON array of names
    isbn13            TEXT,
    isbn10            TEXT,
    publisher         TEXT,
    published_date    TEXT,
    language          TEXT,
    description       TEXT,
    page_count        INTEGER CHECK (page_count IS NULL OR page_count >= 0),
    page_count_source TEXT CHECK (page_count_source IS NULL OR page_count_source IN ('manual', 'metadata', 'estimate')),
    series            TEXT,
    series_index      REAL,
    has_cover         INTEGER NOT NULL DEFAULT 0,
    cover_version     INTEGER NOT NULL DEFAULT 0,   -- bumped on every cover change, used for cache busting
    annas_md5         TEXT,
    added_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX idx_books_isbn13 ON books(isbn13);
CREATE INDEX idx_books_title  ON books(title COLLATE NOCASE);

CREATE TABLE book_files (
    id            TEXT PRIMARY KEY,
    book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    format        TEXT NOT NULL CHECK (format IN ('epub', 'mobi', 'azw3')),
    file_path     TEXT NOT NULL,                    -- relative to DATA_DIR/books
    original_name TEXT NOT NULL,
    file_size     INTEGER NOT NULL,
    sha256        TEXT NOT NULL,
    uploaded_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    uploaded_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX        idx_book_files_book   ON book_files(book_id);
CREATE UNIQUE INDEX idx_book_files_sha256 ON book_files(sha256);

CREATE TABLE genres (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE book_genres (
    book_id  TEXT    NOT NULL REFERENCES books(id)  ON DELETE CASCADE,
    genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
    PRIMARY KEY (book_id, genre_id)
);

CREATE INDEX idx_book_genres_genre ON book_genres(genre_id);

-- Per-user reading state. A missing row means 'unread'.
-- rating stores half stars as integers: 2 = 1.0 stars ... 10 = 5.0 stars.
CREATE TABLE reading_states (
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id     TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    status      TEXT    NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'reading', 'read')),
    rating      INTEGER CHECK (rating IS NULL OR rating BETWEEN 2 AND 10),
    started_at  TEXT,
    finished_at TEXT,
    notes       TEXT,
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (user_id, book_id)
);

CREATE INDEX idx_reading_status   ON reading_states(user_id, status);
CREATE INDEX idx_reading_finished ON reading_states(user_id, finished_at);
