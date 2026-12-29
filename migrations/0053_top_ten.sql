-- Selbst gewählte Top 10 je Lesejahr. Gezeigt wird nur, was in dem Jahr beendet wurde.
CREATE TABLE top_ten (
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year     INTEGER NOT NULL,
    book_id  TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 10),
    PRIMARY KEY (user_id, year, book_id)
);
CREATE INDEX idx_top_ten_book ON top_ten(book_id);
