-- Performance-Indizes fuer Reading States, Circle-Klone und Serien-Abfragen.

CREATE INDEX IF NOT EXISTS idx_reading_states_book_user ON reading_states(book_id, user_id);
CREATE INDEX IF NOT EXISTS idx_books_added_by_cloned ON books(added_by, cloned_from_book_id);
CREATE INDEX IF NOT EXISTS idx_books_series_nocase ON books(series COLLATE NOCASE);
