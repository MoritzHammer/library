-- Priorität gilt nur für den Status, in dem sie vergeben wurde ("Als Nächstes" bzw. "Wieder lesen").
-- Bei jedem Statuswechsel wird sie geleert, egal über welchen Weg (Buchseite, KOReader, Reader, Leselog).
-- Ungelesen und Abgebrochen bedeuten dasselbe; ein im selben Schritt neu gesetzter Wert bleibt.
CREATE TRIGGER IF NOT EXISTS trg_reading_states_clear_rank
AFTER UPDATE OF status ON reading_states
WHEN NEW.wishlist_rank IS NOT NULL
 AND NEW.wishlist_rank IS OLD.wishlist_rank
 AND NEW.status <> OLD.status
 AND (NEW.status IN ('reading', 'read') OR OLD.status IN ('reading', 'read'))
BEGIN
    UPDATE reading_states SET wishlist_rank = NULL
    WHERE user_id = NEW.user_id AND book_id = NEW.book_id;
END;

-- Seitenstände von der Buchseite wurden bisher nicht als Leseaktivität gezählt.
-- Die letzten 14 Tage lassen sich aus dem Änderungsverlauf nachtragen (ein Eintrag je Buch und Tag).
-- Ausgelassen: Statuswechsel, zurückgesetzte Bücher und Tage mit eigenem Eintrag ohne Buch (sonst doppelt).
INSERT INTO reading_logs (id, user_id, book_id, log_date, pages_read, minutes_read, source, created_at)
SELECT lower(hex(randomblob(16))), c.user_id, c.book_id, c.day, SUM(c.delta), 0, 'page', MAX(c.created_at)
FROM (
    SELECT u.user_id, u.book_id, u.created_at,
           date(u.created_at, 'localtime') AS day,
           CASE WHEN u.old_value IS NULL THEN MIN(CAST(u.new_value AS INTEGER), 200)
                ELSE CAST(u.new_value AS INTEGER) - CAST(u.old_value AS INTEGER) END AS delta
    FROM book_undo_log u
    JOIN reading_states rs ON rs.user_id = u.user_id AND rs.book_id = u.book_id AND rs.status IN ('reading', 'read')
    WHERE u.field = 'current_page'
      AND u.new_value IS NOT NULL
      AND u.created_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-14 days')
      AND NOT EXISTS (SELECT 1 FROM book_undo_log s
                      WHERE s.group_id = u.group_id AND s.book_id = u.book_id AND s.field = 'status')
      AND (u.old_value IS NOT NULL
           OR (NOT EXISTS (SELECT 1 FROM reading_logs l WHERE l.user_id = u.user_id AND l.book_id = u.book_id)
               AND NOT EXISTS (SELECT 1 FROM book_undo_log e
                               WHERE e.user_id = u.user_id AND e.book_id = u.book_id
                                 AND e.field = 'current_page' AND e.id < u.id)))
) c
WHERE NOT EXISTS (SELECT 1 FROM reading_logs l
                  WHERE l.user_id = c.user_id AND l.log_date = c.day AND l.book_id IS NULL AND l.pages_read > 0)
GROUP BY c.user_id, c.book_id, c.day
HAVING SUM(c.delta) BETWEEN 1 AND 500;
