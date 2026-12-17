-- Markierungen im Web-Reader: Position (Datei, Kapitel, Zeichen-Offset, Kontext) und Farbe je Zitat.
ALTER TABLE book_quotes ADD COLUMN file_id TEXT;
ALTER TABLE book_quotes ADD COLUMN chapter_idx INTEGER;
ALTER TABLE book_quotes ADD COLUMN char_offset INTEGER;
ALTER TABLE book_quotes ADD COLUMN anchor_before TEXT;
ALTER TABLE book_quotes ADD COLUMN anchor_after TEXT;
ALTER TABLE book_quotes ADD COLUMN color TEXT CHECK (color IS NULL OR color IN ('yellow', 'green', 'blue', 'pink'));

CREATE INDEX IF NOT EXISTS idx_book_quotes_reader ON book_quotes(user_id, book_id, file_id, chapter_idx);
