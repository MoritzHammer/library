-- Zitate wiederholen (Spaced Repetition): ein Eintrag je Nutzer und Zitat. Stufe 0-5 bestimmt den Abstand.
CREATE TABLE quote_reviews (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quote_id     TEXT    NOT NULL REFERENCES book_quotes(id) ON DELETE CASCADE,
    stage        INTEGER NOT NULL DEFAULT 0 CHECK (stage BETWEEN 0 AND 5),
    due_on       TEXT    NOT NULL,
    last_seen_on TEXT,
    PRIMARY KEY (user_id, quote_id)
);

CREATE INDEX idx_quote_reviews_due ON quote_reviews(user_id, due_on);
CREATE INDEX idx_quote_reviews_seen ON quote_reviews(user_id, last_seen_on);
