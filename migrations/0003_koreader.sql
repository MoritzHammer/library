-- KOReader Progress Sync (KOSync protocol) support:
-- book_files.koreader_hash stores KOReader's partial MD5 hash so synced
-- e-reader progress automatically updates reading_states.current_page & status.

ALTER TABLE book_files ADD COLUMN koreader_hash TEXT;
CREATE INDEX idx_book_files_koreader_hash ON book_files(koreader_hash);

CREATE TABLE koreader_sync (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document   TEXT    NOT NULL,
    progress   TEXT    NOT NULL,
    percentage REAL    NOT NULL,
    device     TEXT    NOT NULL DEFAULT '',
    device_id  TEXT    NOT NULL DEFAULT '',
    timestamp  INTEGER NOT NULL,
    PRIMARY KEY (user_id, document)
);
