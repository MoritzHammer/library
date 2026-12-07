-- Paket 3: Multi-Target Reading Goals (authors, genres, continents) & lightweight author continent cache.

ALTER TABLE reading_goals ADD COLUMN target_authors INTEGER;
ALTER TABLE reading_goals ADD COLUMN target_genres INTEGER;
ALTER TABLE reading_goals ADD COLUMN target_continents INTEGER;

CREATE TABLE IF NOT EXISTS author_geo (
    author_key TEXT PRIMARY KEY,
    author_name TEXT NOT NULL,
    country TEXT,
    continent TEXT,
    updated_at TEXT NOT NULL
);
