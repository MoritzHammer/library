-- Zitate: mehrere Kategorien je Zitat, eigene Liste je Nutzer (umbenennen, löschen) und öffentliche Links.
CREATE TABLE quote_categories (
    id      INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name    TEXT    NOT NULL COLLATE NOCASE,
    UNIQUE (user_id, name)
);
CREATE TABLE quote_category_links (
    quote_id    TEXT    NOT NULL REFERENCES book_quotes(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES quote_categories(id) ON DELETE CASCADE,
    PRIMARY KEY (quote_id, category_id)
) WITHOUT ROWID;
CREATE INDEX idx_quote_category_links_cat ON quote_category_links(category_id);

INSERT OR IGNORE INTO quote_categories (user_id, name)
SELECT user_id, TRIM(category) FROM book_quotes WHERE TRIM(COALESCE(category, '')) != '' ORDER BY created_at;
INSERT INTO quote_category_links (quote_id, category_id)
SELECT q.id, c.id FROM book_quotes q
JOIN quote_categories c ON c.user_id = q.user_id AND c.name = TRIM(q.category);

DROP INDEX IF EXISTS idx_book_quotes_user_cat;
ALTER TABLE book_quotes DROP COLUMN category;

-- Öffentlicher Link auf ein Zitat. Widerruf setzt revoked_at, ein Zitat hat höchstens einen aktiven Link.
CREATE TABLE quote_shares (
    token      TEXT    PRIMARY KEY,
    quote_id   TEXT    NOT NULL REFERENCES book_quotes(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL,
    revoked_at TEXT
);
CREATE INDEX idx_quote_shares_quote ON quote_shares(quote_id, revoked_at);
