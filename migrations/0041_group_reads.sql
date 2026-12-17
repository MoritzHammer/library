-- Gemeinsam lesen (Lesekreis): Runden mit Buch-Kopie, Zieldatum, Fortschritt je Mitglied und Kommentaren.
-- Der Ersteller besitzt die Runde. Mitglieder teilen nur den Fortschritt (Prozent) ihres verknüpften Buchs.

CREATE TABLE group_reads (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
    authors     TEXT    NOT NULL DEFAULT '[]',          -- JSON-Array, Kopie aus dem Buch
    isbn13      TEXT,                                    -- Kopie, keine Verknüpfung
    page_count  INTEGER CHECK (page_count IS NULL OR page_count >= 0),
    target_date TEXT    CHECK (target_date IS NULL OR length(target_date) = 10),  -- JJJJ-MM-TT
    note        TEXT    CHECK (note IS NULL OR length(note) <= 2000),
    status      TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
    created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    updated_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    ended_at    TEXT
);

CREATE INDEX idx_group_reads_owner ON group_reads(owner_id);

-- Mitgliedschaft: 'invited' (nur Einladung sichtbar) oder 'accepted' (Fortschritt geteilt).
-- Der Ersteller ist immer 'accepted'. book_id zeigt auf ein eigenes Buch des Mitglieds
-- (ON DELETE SET NULL: ein gelöschtes Buch lässt nur die Prozentangabe übrig).
CREATE TABLE group_read_members (
    read_id          INTEGER NOT NULL REFERENCES group_reads(id) ON DELETE CASCADE,
    user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state            TEXT    NOT NULL CHECK (state IN ('invited', 'accepted')),
    book_id          TEXT    REFERENCES books(id) ON DELETE SET NULL,
    progress_percent INTEGER NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
    invited_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    joined_at        TEXT,
    updated_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (read_id, user_id)
);

CREATE INDEX idx_group_read_members_user ON group_read_members(user_id);

-- Kommentare hängen an einem Fortschritt (Prozent). Spoilerschutz passiert in der Antwort des Servers.
CREATE TABLE group_read_comments (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    read_id          INTEGER NOT NULL REFERENCES group_reads(id) ON DELETE CASCADE,
    user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    progress_percent INTEGER NOT NULL CHECK (progress_percent BETWEEN 0 AND 100),
    body             TEXT    NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
    created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX idx_group_read_comments_read ON group_read_comments(read_id, id);

-- Benachrichtigungen: die Tabelle erlaubt nur feste Arten (CHECK), daher wird sie neu aufgebaut.
-- Bestehende Zeilen bleiben erhalten.
CREATE TABLE notifications_new (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT    NOT NULL CHECK (kind IN ('request_received', 'request_approved', 'request_declined', 'request_returned', 'read_invite', 'read_comment')),
    reference_id INTEGER NOT NULL,
    read_at      TEXT,
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

INSERT INTO notifications_new (id, user_id, kind, reference_id, read_at, created_at)
    SELECT id, user_id, kind, reference_id, read_at, created_at FROM notifications;

DROP TABLE notifications;
ALTER TABLE notifications_new RENAME TO notifications;

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, read_at, created_at DESC);
