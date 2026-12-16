-- Widgets (Übersicht) und Widget-Schnittstelle (T85).
-- Layout pro Nutzer als JSON; fehlt die Zeile, gilt die Standardanordnung.
CREATE TABLE user_widget_layouts (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    layout     TEXT    NOT NULL,
    updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Eigener, nur lesender Widget-Schlüssel pro Nutzer. Gespeichert wird nur der SHA-256-Hash.
CREATE TABLE widget_keys (
    user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    key_hash     TEXT    NOT NULL UNIQUE,
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    last_used_at TEXT
);
