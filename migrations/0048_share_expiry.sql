-- Optionales Ablaufdatum für Teilen-Links (Bücher und Zitate).
-- NULL bedeutet unbegrenzt gültig bis zum manuellen Widerruf.

ALTER TABLE book_shares ADD COLUMN expires_at TEXT;
ALTER TABLE quote_shares ADD COLUMN expires_at TEXT;
