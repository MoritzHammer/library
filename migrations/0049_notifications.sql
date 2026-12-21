-- T81: Benachrichtigungen pro Nutzer (ntfy oder generischer Webhook).
CREATE TABLE IF NOT EXISTS user_notifications (
    user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    kind           TEXT NOT NULL DEFAULT 'none' CHECK (kind IN ('none', 'ntfy', 'webhook')),
    url            TEXT NOT NULL DEFAULT '',
    topic          TEXT NOT NULL DEFAULT '',
    token          TEXT NOT NULL DEFAULT '',
    ev_inbox       INTEGER NOT NULL DEFAULT 1,
    ev_loan_due    INTEGER NOT NULL DEFAULT 1,
    ev_circle_req  INTEGER NOT NULL DEFAULT 1,
    ev_public_req  INTEGER NOT NULL DEFAULT 1,
    ev_nightly_err INTEGER NOT NULL DEFAULT 1,
    updated_at     TEXT NOT NULL
);

-- Merkt gesendete Ausleihe-Hinweise pro Nutzer, Buch und Fälligkeitsdatum (keine Wiederholungsflut).
CREATE TABLE IF NOT EXISTS notification_sent_loans (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    due_date   TEXT NOT NULL,
    sent_at    TEXT NOT NULL,
    PRIMARY KEY (user_id, book_id, due_date)
);
