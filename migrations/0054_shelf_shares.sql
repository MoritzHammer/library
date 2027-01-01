-- Öffentliche Regale: je Nutzer und Auswahl (`what`, z. B. jahr/2026) höchstens ein Link. Nicht mehr teilen löscht die Zeile.
CREATE TABLE shelf_shares (
    token      TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    what       TEXT    NOT NULL,
    created_at TEXT    NOT NULL,
    expires_at TEXT,
    UNIQUE (user_id, what)
);
CREATE TRIGGER shelf_shares_shelf_deleted AFTER DELETE ON shelves BEGIN
    DELETE FROM shelf_shares WHERE what = 'regal/' || OLD.id;
END;
CREATE TRIGGER shelf_shares_tag_deleted AFTER DELETE ON tags BEGIN
    DELETE FROM shelf_shares WHERE what = 'tag/' || OLD.id;
END;
