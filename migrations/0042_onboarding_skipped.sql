-- Einrichtung: "Nicht mehr anzeigen" wird getrennt vom Abschluss gespeichert (onboarding_done_at).
-- Zustand: erledigt (done_at gesetzt), übersprungen (skipped = 1), sonst offen.
ALTER TABLE users ADD COLUMN onboarding_skipped INTEGER NOT NULL DEFAULT 0;
