-- Werke (T16): Eine Gruppe je Nutzer fasst Ausgaben desselben Werks zusammen (z. B. deutsche
-- und englische Ausgabe). Ausgaben bleiben eigene Buch-Datensätze; nur die Zuordnung ist neu.
-- Eine Gruppe mit weniger als zwei Ausgaben löst sich automatisch auf (Trigger unten).
CREATE TABLE works (
    id         TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title      TEXT,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    UNIQUE (id, user_id)
);

-- Eindeutige Zuordnung je Nutzer und Buch: ein Buch gehört höchstens zu einem Werk desselben Nutzers.
-- Das zusammengesetzte Fremdschlüsselpaar stellt sicher, dass Gruppe und Buch demselben Nutzer gehören.
CREATE TABLE work_books (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id    TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    work_id    TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (user_id, book_id),
    FOREIGN KEY (work_id, user_id) REFERENCES works(id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_work_books_work ON work_books(work_id);

-- Abgelehnte Vorschläge "Gehört zum selben Werk?" (book_a < book_b).
CREATE TABLE work_rejections (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_a     TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    book_b     TEXT    NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    PRIMARY KEY (user_id, book_a, book_b),
    CHECK (book_a < book_b)
);

-- Auflösen: Nach dem Entfernen einer Ausgabe bleibt bei nur noch einer Ausgabe keine Gruppe übrig.
CREATE TRIGGER work_books_dissolve_small AFTER DELETE ON work_books
BEGIN
    DELETE FROM works
     WHERE id = OLD.work_id
       AND (SELECT COUNT(*) FROM work_books WHERE work_id = OLD.work_id) < 2;
END;
