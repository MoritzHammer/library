-- Einrichtung und Funktions-Tour (T87). NULL = noch offen.
ALTER TABLE users ADD COLUMN onboarding_done_at TEXT;
ALTER TABLE users ADD COLUMN tour_done_at TEXT;

-- Bestandsnutzer mit schon vorhandenen Büchern sollen den Einrichtungs-Assistenten nicht sehen.
UPDATE users
   SET onboarding_done_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
 WHERE id IN (SELECT added_by FROM books WHERE added_by IS NOT NULL);
