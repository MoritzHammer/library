-- Rückschritte im Seitenstand (Tippfehler, Sprung an den Anfang) merken: Seiten, die danach nur
-- wieder aufgeholt werden, zählen nicht noch einmal als gelesen. Gilt für den Tag in page_debt_date.
ALTER TABLE reading_states ADD COLUMN page_debt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reading_states ADD COLUMN page_debt_date TEXT;
