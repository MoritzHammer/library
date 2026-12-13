-- Metadaten-Qualitaetsinbox: verworfene Hinweise und manuell geschuetzte Felder (T10).

CREATE TABLE IF NOT EXISTS quality_dismissals (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id      TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    rule         TEXT    NOT NULL,
    dismissed_at TEXT    NOT NULL,
    PRIMARY KEY (user_id, book_id, rule)
);

CREATE TABLE IF NOT EXISTS book_manual_fields (
    book_id    TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    field      TEXT    NOT NULL,
    updated_at TEXT    NOT NULL,
    PRIMARY KEY (book_id, user_id, field)
);

CREATE INDEX IF NOT EXISTS idx_quality_dismissals_user ON quality_dismissals(user_id);
CREATE INDEX IF NOT EXISTS idx_book_manual_fields_user ON book_manual_fields(user_id, book_id);
