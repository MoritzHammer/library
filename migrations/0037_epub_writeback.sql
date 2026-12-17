-- EPUB-Rückschreiben (T83) und EPUB-Reparatur (T84).

-- Nutzereinstellungen, Standard aus.
ALTER TABLE users ADD COLUMN write_metadata_to_file INTEGER NOT NULL DEFAULT 0 CHECK (write_metadata_to_file IN (0,1));
ALTER TABLE users ADD COLUMN repair_epub_on_import INTEGER NOT NULL DEFAULT 0 CHECK (repair_epub_on_import IN (0,1));

-- Original-Sicherung (einmalig vor der ersten Änderung) und Zustand der Datei.
ALTER TABLE book_files ADD COLUMN original_path TEXT;
ALTER TABLE book_files ADD COLUMN original_sha256 TEXT;
ALTER TABLE book_files ADD COLUMN original_size INTEGER;
-- Vorgemerkter neuer Zustand während eines Schreibvorgangs; NULL = nichts ausstehend.
ALTER TABLE book_files ADD COLUMN pending_sha256 TEXT;
ALTER TABLE book_files ADD COLUMN pending_size INTEGER;
ALTER TABLE book_files ADD COLUMN pending_koreader_hash TEXT;
ALTER TABLE book_files ADD COLUMN metadata_written_at TEXT;
ALTER TABLE book_files ADD COLUMN repaired_at TEXT;

-- Alle KOReader-Hashes einer Datei. Nach einem Schreibvorgang bleibt der alte Hash
-- erhalten, damit Geräte mit der alten Datei weiterhin dem Buch zugeordnet werden.
CREATE TABLE book_file_hashes (
    koreader_hash TEXT NOT NULL,
    book_file_id  TEXT NOT NULL REFERENCES book_files(id) ON DELETE CASCADE,
    PRIMARY KEY (koreader_hash, book_file_id)
);
CREATE INDEX idx_book_file_hashes_file ON book_file_hashes(book_file_id);

INSERT OR IGNORE INTO book_file_hashes (koreader_hash, book_file_id)
    SELECT koreader_hash, id FROM book_files WHERE koreader_hash IS NOT NULL;

CREATE TRIGGER book_files_hash_ins AFTER INSERT ON book_files
WHEN NEW.koreader_hash IS NOT NULL
BEGIN
    INSERT OR IGNORE INTO book_file_hashes (koreader_hash, book_file_id) VALUES (NEW.koreader_hash, NEW.id);
END;

CREATE TRIGGER book_files_hash_upd AFTER UPDATE OF koreader_hash ON book_files
WHEN NEW.koreader_hash IS NOT NULL
BEGIN
    INSERT OR IGNORE INTO book_file_hashes (koreader_hash, book_file_id) VALUES (NEW.koreader_hash, NEW.id);
END;
