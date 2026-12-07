-- Paket 4: Cached external Book-Score ("IMDb score for books") & Wikidata enrichment
-- (awards, film/TV adaptations, original title/language, author pseudonyms).

CREATE TABLE IF NOT EXISTS book_enrichment (
    book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    score_avg REAL,
    score_count INTEGER,
    score_source TEXT,
    awards_json TEXT NOT NULL DEFAULT '[]',
    adaptations_json TEXT NOT NULL DEFAULT '[]',
    original_title TEXT,
    original_language TEXT,
    author_pseudonyms_json TEXT NOT NULL DEFAULT '[]',
    wikidata_qid TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS book_score_cache (
    cache_key TEXT PRIMARY KEY,
    score_avg REAL,
    score_count INTEGER,
    score_source TEXT,
    updated_at TEXT NOT NULL
);
