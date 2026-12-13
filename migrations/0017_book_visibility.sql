-- Strikte Nutzer-Isolation (Opt-in-Teilen):
-- Jedes Buch gehört dem Nutzer in `books.added_by`. Andere Nutzer sehen es nur, wenn der
-- Besitzer es ausdrücklich freigibt (`shared = 1`). Standard ist privat.
ALTER TABLE books ADD COLUMN shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1));

-- Altbestand ohne Besitzer (Nutzer gelöscht oder aus der Zeit vor der Besitzerspeicherung)
-- bleibt für alle sichtbar, sonst wäre er für niemanden mehr erreichbar.
UPDATE books SET shared = 1 WHERE added_by IS NULL;

CREATE INDEX IF NOT EXISTS idx_books_owner ON books(added_by, shared);

-- Dieselbe Datei darf bei verschiedenen Nutzern liegen: Eindeutigkeit gilt je Buch, nicht global.
DROP INDEX IF EXISTS idx_book_files_sha256;
CREATE UNIQUE INDEX IF NOT EXISTS idx_book_files_book_sha256 ON book_files(book_id, sha256);
CREATE INDEX IF NOT EXISTS idx_book_files_sha256 ON book_files(sha256);
