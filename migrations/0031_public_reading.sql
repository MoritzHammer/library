-- Eigenständige Privatsphäre-Einstellung: "Aktuell am Lesen" öffentlich.
-- Standard 0 (Opt-in), bestehende Nutzer übernehmen das bisherige Verhalten aus public_profile.
ALTER TABLE users ADD COLUMN public_reading INTEGER NOT NULL DEFAULT 0 CHECK (public_reading IN (0,1));
UPDATE users SET public_reading = public_profile;
