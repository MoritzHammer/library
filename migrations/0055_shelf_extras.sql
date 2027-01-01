-- Farbe je Cover für den Buchrücken im geteilten Regal. Ein neues Cover hat eine neue Version und wird neu bestimmt.
CREATE TABLE cover_tones (
    book_id TEXT    PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    tone    TEXT    NOT NULL
);

-- Zweites Regal auf derselben Seite: Adresse seines öffentlichen Links und Darstellung (`eins` oder `vergleich`).
ALTER TABLE shelf_shares ADD COLUMN partner TEXT;
ALTER TABLE shelf_shares ADD COLUMN mode TEXT NOT NULL DEFAULT 'eins';

-- Die Wunschliste hat jetzt eine eigene Auswahl, auf der Besucher Geschenke reservieren. Bestehende Links ziehen um.
UPDATE shelf_shares SET what = 'wunschliste' WHERE what IN (SELECT 'regal/' || id FROM shelves WHERE is_default = 1 AND shelves.user_id = shelf_shares.user_id);
