-- Paket 2: E-Reader Delivery Profiles (own & external drop-boxes without polluting main library)
-- plus KOReader plugin book requests.

CREATE TABLE IF NOT EXISTS ereader_devices (
    id            TEXT PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    kind          TEXT NOT NULL DEFAULT 'external',
    token         TEXT NOT NULL UNIQUE,
    allow_library INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ereader_devices_user ON ereader_devices(user_id);

CREATE TABLE IF NOT EXISTS ereader_queue_items (
    id              TEXT PRIMARY KEY,
    device_id       TEXT NOT NULL REFERENCES ereader_devices(id) ON DELETE CASCADE,
    book_id         TEXT REFERENCES books(id) ON DELETE CASCADE,
    file_id         TEXT REFERENCES book_files(id) ON DELETE CASCADE,
    title           TEXT NOT NULL,
    author          TEXT,
    format          TEXT NOT NULL,
    original_name   TEXT NOT NULL,
    standalone_path TEXT,
    file_size       INTEGER NOT NULL DEFAULT 0,
    downloaded_at   TEXT,
    created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ereader_queue_device ON ereader_queue_items(device_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ereader_requests (
    id          TEXT PRIMARY KEY,
    device_id   TEXT NOT NULL REFERENCES ereader_devices(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    author      TEXT,
    note        TEXT,
    status      TEXT NOT NULL DEFAULT 'open',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ereader_requests_device ON ereader_requests(device_id, status, created_at DESC);
