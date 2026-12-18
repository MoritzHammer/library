-- Schnellzugriff (Scriptable, Kurzbefehle): eigener Schlüssel pro Nutzer, der genau zwei
-- Schreibaktionen erlaubt (Seiten für heute eintragen, Buch schnell anlegen) und den
-- Widget-Status lesen darf. Gespeichert wird nur der SHA-256-Hash.
CREATE TABLE IF NOT EXISTS quick_keys (
    user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    key_hash     TEXT    NOT NULL UNIQUE,
    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    last_used_at TEXT
);
