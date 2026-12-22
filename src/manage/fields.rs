//! Mehrfachbearbeitung: Autor, Genres, Sprache, Verlag und Reihe für viele Bücher auf einmal setzen.

use serde::Deserialize;
use sqlx::SqliteConnection;

use crate::{
    books::{cleanup_genres, set_genres},
    error::{AppError, AppResult},
    util::now_iso,
};

/// Nur gefüllte Felder werden geschrieben, leere bleiben je Buch wie sie sind.
#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct BulkFields {
    pub authors: Vec<String>,
    pub genres: Vec<String>,
    /// true ersetzt die vorhandenen Genres, false ergänzt sie.
    pub replace_genres: bool,
    pub language: Option<String>,
    pub publisher: Option<String>,
    pub series: Option<String>,
}

fn clean_list(raw: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for v in raw.iter().map(|v| v.trim()).filter(|v| !v.is_empty()) {
        if !out.iter().any(|x| x.eq_ignore_ascii_case(v)) {
            out.push(v.to_string());
        }
    }
    out
}

fn clean(raw: &Option<String>) -> Option<String> {
    crate::util::clean(raw.clone())
}

/// Setzt die Felder an eigenen Büchern. Gibt die IDs der geänderten Bücher zurück; fremde werden übergangen.
pub async fn set_fields(conn: &mut SqliteConnection, user_id: i64, ids: &[String], f: &BulkFields) -> AppResult<Vec<String>> {
    let authors = clean_list(&f.authors);
    let genres = clean_list(&f.genres);
    let language = clean(&f.language).map(|l| l.to_ascii_lowercase());
    let publisher = clean(&f.publisher);
    let series = clean(&f.series);
    if authors.is_empty() && genres.is_empty() && language.is_none() && publisher.is_none() && series.is_none() {
        return Err(AppError::bad("Bitte mindestens ein Feld ausfüllen."));
    }
    let authors_json = (!authors.is_empty()).then(|| serde_json::to_string(&authors).unwrap_or_else(|_| "[]".into()));
    let mut changed = Vec::new();
    for id in ids {
        // Die Bandnummer gehört zur alten Reihe und fällt bei einem Wechsel weg.
        let res = sqlx::query(
            "UPDATE books SET
                authors = COALESCE(?1, authors),
                language = COALESCE(?2, language),
                publisher = COALESCE(?3, publisher),
                series_index = CASE WHEN ?4 IS NULL OR series = ?4 COLLATE NOCASE THEN series_index END,
                series = COALESCE(?4, series),
                updated_at = ?5
             WHERE id = ?6 AND added_by = ?7",
        )
        .bind(&authors_json)
        .bind(&language)
        .bind(&publisher)
        .bind(&series)
        .bind(now_iso())
        .bind(id)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
        if res.rows_affected() == 0 {
            continue;
        }
        if authors_json.is_some() {
            crate::quality::mark_manual_fields(&mut *conn, id, user_id, &["authors"]).await?;
        }
        if !genres.is_empty() {
            let mut all: Vec<String> = Vec::new();
            if !f.replace_genres {
                all = sqlx::query_scalar(
                    "SELECT g.name FROM genres g JOIN book_genres bg ON bg.genre_id = g.id WHERE bg.book_id = ? ORDER BY bg.rowid",
                )
                .bind(id)
                .fetch_all(&mut *conn)
                .await?;
            }
            all.extend(genres.iter().cloned());
            set_genres(&mut *conn, id, &all).await?;
        }
        changed.push(id.clone());
    }
    cleanup_genres(conn).await?;
    Ok(changed)
}
