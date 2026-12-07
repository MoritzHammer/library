-- Track last-seen OPDS & KOSync connection status per user and per e-reader device.

ALTER TABLE users ADD COLUMN last_opds_at TEXT;
ALTER TABLE users ADD COLUMN last_opds_client TEXT;
ALTER TABLE users ADD COLUMN last_kosync_at TEXT;
ALTER TABLE users ADD COLUMN last_kosync_device TEXT;

ALTER TABLE ereader_devices ADD COLUMN last_opds_at TEXT;
ALTER TABLE ereader_devices ADD COLUMN last_plugin_at TEXT;
