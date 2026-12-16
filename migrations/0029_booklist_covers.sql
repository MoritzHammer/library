-- Cover-Status je Listeneintrag der Bestenlisten (T67). Fehlende Zeile gilt als „pending“.
CREATE TABLE booklist_covers (
    list_id     TEXT    NOT NULL,
    rank        INTEGER NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ok', 'failed')),
    attempts    INTEGER NOT NULL DEFAULT 0,
    resolved_at TEXT,
    cover_path  TEXT,
    PRIMARY KEY (list_id, rank)
);
