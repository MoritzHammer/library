//! Tagebuch: der Verlauf der gelesenen Bücher, je Nutzer getrennt, neueste zuerst.
//!
//! Es gibt keine eigene Tabelle. Ein Eintrag ist ein beendeter Lesedurchgang: der aktuelle Lesestand
//! oder ein früherer aus `reading_sessions`. Ein erneut gelesenes Buch steht also mehrmals da.

use axum::{extract::State, Extension, Json};
use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{auth::CurrentUser, error::AppResult, state::AppState};

#[derive(Debug, Serialize)]
pub struct Entry {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub page_count: Option<i64>,
    pub has_cover: bool,
    pub cover_version: i64,
    /// Tag des Beendens, JJJJ-MM-TT.
    pub finished_on: String,
    /// Bewertung dieses Durchgangs, 2 bis 10.
    pub rating: Option<i64>,
}

#[derive(FromRow)]
struct EntryRow {
    id: String,
    title: String,
    authors: String,
    page_count: Option<i64>,
    has_cover: bool,
    cover_version: i64,
    finished_on: String,
    rating: Option<i64>,
}

/// Steht derselbe Tag im Lesestand und als früherer Durchgang, ist das ein Eintrag mit der aktuellen Bewertung.
pub async fn list(db: &SqlitePool, user_id: i64) -> AppResult<Vec<Entry>> {
    let sql = format!(
        "WITH f AS (
            SELECT book_id, substr(finished_at, 1, 10) AS day, rating, rating AS current FROM reading_states
             WHERE user_id = {user_id} AND status = 'read'
            UNION ALL
            SELECT book_id, substr(finished_at, 1, 10), rating, NULL FROM reading_sessions
             WHERE user_id = {user_id}
         )
         SELECT b.id, b.title, b.authors, b.page_count, b.has_cover, b.cover_version,
                f.day AS finished_on, COALESCE(MAX(f.current), MAX(f.rating)) AS rating
         FROM f JOIN books b ON b.id = f.book_id
         WHERE date(f.day) = f.day AND {}
         GROUP BY b.id, f.day
         ORDER BY f.day DESC, b.title COLLATE NOCASE, b.id",
        crate::visibility::accessible("b", user_id),
    );
    let rows: Vec<EntryRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).fetch_all(db).await?;
    Ok(rows
        .into_iter()
        .map(|r| Entry {
            id: r.id,
            title: r.title,
            authors: crate::books::parse_authors(&r.authors),
            page_count: r.page_count,
            has_cover: r.has_cover,
            cover_version: r.cover_version,
            finished_on: r.finished_on,
            rating: r.rating,
        })
        .collect())
}

pub async fn list_handler(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Vec<Entry>>> {
    Ok(Json(list(&state.db, user.id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::test_state;

    async fn add_book(db: &SqlitePool, owner: i64, id: &str) {
        sqlx::query("INSERT INTO books (id, title, authors, added_by) VALUES (?, ?, '[\"Autorin\"]', ?)")
            .bind(id)
            .bind(id)
            .bind(owner)
            .execute(db)
            .await
            .unwrap();
    }

    async fn state_of(db: &SqlitePool, user: i64, id: &str, status: &str, day: Option<&str>, rating: Option<i64>) {
        sqlx::query("INSERT INTO reading_states (user_id, book_id, status, finished_at, rating) VALUES (?, ?, ?, ?, ?)")
            .bind(user)
            .bind(id)
            .bind(status)
            .bind(day)
            .bind(rating)
            .execute(db)
            .await
            .unwrap();
    }

    async fn session(db: &SqlitePool, user: i64, id: &str, day: Option<&str>, rating: Option<i64>) {
        sqlx::query("INSERT INTO reading_sessions (id, user_id, book_id, finished_at, rating, created_at) VALUES (?, ?, ?, ?, ?, '')")
            .bind(crate::util::new_id())
            .bind(user)
            .bind(id)
            .bind(day)
            .bind(rating)
            .execute(db)
            .await
            .unwrap();
    }

    async fn short(db: &SqlitePool, user: i64) -> Vec<(String, String, Option<i64>)> {
        list(db, user).await.unwrap().into_iter().map(|e| (e.finished_on, e.id, e.rating)).collect()
    }

    fn entry(day: &str, id: &str, rating: Option<i64>) -> (String, String, Option<i64>) {
        (day.into(), id.into(), rating)
    }

    #[tokio::test]
    async fn every_finished_read_is_one_entry_newest_first() {
        let (state, uid) = test_state("diary_entries").await;
        let db = &state.db;
        for id in ["alt", "neu", "offen", "ohne", "abbruch"] {
            add_book(db, uid, id).await;
        }
        state_of(db, uid, "alt", "read", Some("2026-03-04"), Some(6)).await;
        state_of(db, uid, "neu", "read", Some("2026-05-06"), None).await;
        // Läuft gerade zum zweiten Mal, der erste Durchgang bleibt im Verlauf.
        state_of(db, uid, "offen", "reading", None, Some(4)).await;
        session(db, uid, "offen", Some("2026-04-01"), Some(8)).await;
        state_of(db, uid, "ohne", "read", None, None).await;
        state_of(db, uid, "abbruch", "abandoned", Some("2026-04-02"), None).await;
        // Früherer Durchgang, derselbe Tag noch einmal und einer ohne Ende.
        session(db, uid, "alt", Some("2024-02-29"), Some(10)).await;
        session(db, uid, "alt", Some("2026-03-04"), Some(9)).await;
        session(db, uid, "alt", None, Some(9)).await;

        assert_eq!(
            short(db, uid).await,
            [entry("2026-05-06", "neu", None), entry("2026-04-01", "offen", Some(8)), entry("2026-03-04", "alt", Some(6)), entry("2024-02-29", "alt", Some(10))]
        );
    }

    #[tokio::test]
    async fn other_users_see_nothing() {
        let (state, uid) = test_state("diary_users").await;
        let db = &state.db;
        let ben: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('ben') RETURNING id").fetch_one(db).await.unwrap();
        add_book(db, uid, "b1").await;
        state_of(db, uid, "b1", "read", Some("2026-01-02"), None).await;
        assert!(list(db, ben).await.unwrap().is_empty());
        // Auch mit eigenem Lesestand bleibt ein fremdes, privates Buch unsichtbar, ein freigegebenes nicht.
        state_of(db, ben, "b1", "read", Some("2026-02-03"), None).await;
        session(db, ben, "b1", Some("2025-02-03"), None).await;
        assert!(list(db, ben).await.unwrap().is_empty());
        sqlx::query("UPDATE books SET shared = 1 WHERE id = 'b1'").execute(db).await.unwrap();
        assert_eq!(short(db, ben).await, [entry("2026-02-03", "b1", None), entry("2025-02-03", "b1", None)]);
        assert_eq!(short(db, uid).await, [entry("2026-01-02", "b1", None)]);
    }
}
