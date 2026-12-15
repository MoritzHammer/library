-- Tierliste pro Lesejahr. Bestehende Einträge bleiben als Jahr 0 (alle Jahre) erhalten.
CREATE TABLE tierlists_new (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year       INTEGER NOT NULL DEFAULT 0,
    names      TEXT NOT NULL,
    layout     TEXT NOT NULL,
    removed    TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, year)
);
INSERT INTO tierlists_new (user_id, year, names, layout, removed, updated_at)
    SELECT user_id, 0, names, layout, removed, updated_at FROM tierlists;
DROP TABLE tierlists;
ALTER TABLE tierlists_new RENAME TO tierlists;
