-- One-Click-Share (T69): unratbare Links auf eine Buchseite ohne Anmeldung.
-- Widerruf setzt revoked_at; ein Buch hat höchstens einen aktiven Link.
CREATE TABLE book_shares (
    token      TEXT    PRIMARY KEY,
    book_id    TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    revoked_at TEXT
);
CREATE INDEX idx_book_shares_book ON book_shares(book_id, revoked_at);
