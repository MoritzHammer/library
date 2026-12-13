-- Quote categories, 1-10 ratings, source tracking, and idempotent KOReader highlight sync.
ALTER TABLE book_quotes ADD COLUMN category TEXT;
ALTER TABLE book_quotes ADD COLUMN rating INTEGER CHECK (rating IS NULL OR (rating >= 1 AND rating <= 10));
ALTER TABLE book_quotes ADD COLUMN source TEXT;
ALTER TABLE book_quotes ADD COLUMN external_id TEXT;

CREATE INDEX IF NOT EXISTS idx_book_quotes_user_cat ON book_quotes(user_id, category);
CREATE INDEX IF NOT EXISTS idx_book_quotes_user_ext ON book_quotes(user_id, book_id, external_id);
