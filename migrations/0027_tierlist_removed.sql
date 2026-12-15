-- Aus der Tierliste entfernte Buch-IDs (JSON-Array).
ALTER TABLE tierlists ADD COLUMN removed TEXT NOT NULL DEFAULT '[]';
