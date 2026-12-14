ALTER TABLE reading_states ADD COLUMN plan_target_date TEXT;
ALTER TABLE reading_states ADD COLUMN plan_paused INTEGER NOT NULL DEFAULT 0;
