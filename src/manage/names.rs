//! Autoren, Genres und Reihen aufräumen: auflisten, ähnliche Schreibweisen finden, umbenennen, zusammenlegen.

use std::collections::{BTreeMap, HashMap, HashSet};

use axum::{
    extract::{Extension, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;

use super::spawn_auto_write;
use crate::{
    auth::CurrentUser,
    books::{cleanup_genres, parse_authors, set_genres},
    error::{AppError, AppResult},
    state::AppState,
    util::now_iso,
};

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum NameKind {
    Author,
    Genre,
    Series,
}

#[derive(Serialize)]
pub struct NameItem {
    pub name: String,
    pub count: usize,
}

#[derive(Serialize)]
pub struct NameList {
    pub items: Vec<NameItem>,
    /// Vermutlich gleiche Namen, häufigste Schreibweise zuerst.
    pub groups: Vec<Vec<String>>,
}

#[derive(Deserialize)]
pub struct NameQuery {
    pub kind: NameKind,
}

#[derive(Deserialize)]
pub struct RenameBody {
    pub kind: NameKind,
    pub from: Vec<String>,
    pub to: String,
}

/// Bezeichnungen, die sich nur durch Sprache oder Abkürzung unterscheiden.
const GENRE_SYNONYMS: &[&[&str]] = &[
    &["scifi", "sciencefiction", "sf", "sciencefictionroman"],
    &["krimi", "kriminalroman", "kriminalromane", "crime", "crimefiction"],
    &["sachbuch", "sachbuecher", "nonfiction"],
    &["biografie", "biographie", "biografien", "biographien", "biography"],
    &["jugendbuch", "jugendbuecher", "youngadult", "youngadultfiction"],
    &["kinderbuch", "kinderbuecher", "childrensbooks"],
    &["geschichte", "history"],
    &["philosophie", "philosophy"],
];

fn compact(raw: &str) -> String {
    crate::quality::author_group_key(raw).chars().filter(|c| c.is_alphanumeric()).collect()
}

fn group_key(kind: NameKind, name: &str) -> String {
    match kind {
        NameKind::Author => compact(name),
        NameKind::Genre => {
            let key = compact(name);
            GENRE_SYNONYMS.iter().find(|g| g.contains(&key.as_str())).map(|g| g[0].to_string()).unwrap_or(key)
        }
        NameKind::Series => {
            let low = name.to_lowercase();
            let mut words: Vec<&str> = low.split_whitespace().collect();
            if words.len() > 1 && ["der", "die", "das", "the"].contains(&words[0]) {
                words.remove(0);
            }
            if words.len() > 1 && ["reihe", "serie", "series", "saga"].contains(&words[words.len() - 1]) {
                words.pop();
            }
            compact(&words.join(" "))
        }
    }
}

async fn counts(conn: &mut SqliteConnection, user_id: i64, kind: NameKind) -> AppResult<BTreeMap<String, usize>> {
    let raw: Vec<String> = match kind {
        NameKind::Author => sqlx::query_scalar::<_, String>("SELECT authors FROM books WHERE added_by = ?")
            .bind(user_id)
            .fetch_all(conn)
            .await?
            .iter()
            .flat_map(|a| parse_authors(a))
            .collect(),
        NameKind::Genre => {
            sqlx::query_scalar(
                "SELECT g.name FROM genres g JOIN book_genres bg ON bg.genre_id = g.id
                 JOIN books b ON b.id = bg.book_id WHERE b.added_by = ?",
            )
            .bind(user_id)
            .fetch_all(conn)
            .await?
        }
        NameKind::Series => {
            sqlx::query_scalar("SELECT series FROM books WHERE added_by = ? AND TRIM(COALESCE(series, '')) != ''")
                .bind(user_id)
                .fetch_all(conn)
                .await?
        }
    };
    let mut map = BTreeMap::new();
    for name in raw.into_iter().filter(|n| !n.trim().is_empty()) {
        *map.entry(name).or_insert(0) += 1;
    }
    Ok(map)
}

pub async fn list_names(conn: &mut SqliteConnection, user_id: i64, kind: NameKind) -> AppResult<NameList> {
    let map = counts(conn, user_id, kind).await?;
    let mut by_key: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for name in map.keys() {
        let key = group_key(kind, name);
        if !key.is_empty() {
            by_key.entry(key).or_default().push(name.clone());
        }
    }
    let mut groups: Vec<Vec<String>> = by_key.into_values().filter(|g| g.len() > 1).collect();
    for g in &mut groups {
        // Bei Gleichstand gewinnt „Vorname Nachname“ vor „Nachname, Vorname“.
        g.sort_by(|a, b| map[b].cmp(&map[a]).then_with(|| a.contains(',').cmp(&b.contains(','))).then_with(|| a.cmp(b)));
    }
    let mut items: Vec<NameItem> = map.into_iter().map(|(name, count)| NameItem { name, count }).collect();
    items.sort_by_key(|i| i.name.to_lowercase());
    Ok(NameList { items, groups })
}

/// Ersetzt alle Namen aus `from` durch `to`. Gibt die IDs der geänderten Bücher zurück.
pub async fn rename(conn: &mut SqliteConnection, user_id: i64, body: &RenameBody) -> AppResult<Vec<String>> {
    let to = body.to.split_whitespace().collect::<Vec<_>>().join(" ");
    let max = if body.kind == NameKind::Genre { 60 } else { 200 };
    if to.is_empty() || to.chars().count() > max {
        return Err(AppError::bad(format!("Der neue Name muss 1 bis {max} Zeichen lang sein.")));
    }
    let from: HashSet<&str> = body.from.iter().map(String::as_str).filter(|n| *n != to).collect();
    if from.is_empty() {
        return Err(AppError::bad("Der Name ist unverändert."));
    }
    let now = now_iso();
    let mut changed: Vec<String> = Vec::new();
    match body.kind {
        NameKind::Author => {
            let rows: Vec<(String, String)> = sqlx::query_as("SELECT id, authors FROM books WHERE added_by = ?")
                .bind(user_id)
                .fetch_all(&mut *conn)
                .await?;
            for (id, raw) in rows {
                let old = parse_authors(&raw);
                if !old.iter().any(|a| from.contains(a.as_str())) {
                    continue;
                }
                let mut new: Vec<String> = Vec::new();
                for a in old {
                    let a = if from.contains(a.as_str()) { to.clone() } else { a };
                    if !new.contains(&a) {
                        new.push(a);
                    }
                }
                sqlx::query("UPDATE books SET authors = ?, updated_at = ? WHERE id = ?")
                    .bind(serde_json::to_string(&new).unwrap_or_else(|_| "[]".into()))
                    .bind(&now)
                    .bind(&id)
                    .execute(&mut *conn)
                    .await?;
                crate::quality::mark_manual_fields(&mut *conn, &id, user_id, &["authors"]).await?;
                changed.push(id);
            }
        }
        NameKind::Series => {
            for name in &from {
                let ids: Vec<String> = sqlx::query_scalar(
                    "UPDATE books SET series = ?, updated_at = ? WHERE added_by = ? AND series = ? RETURNING id",
                )
                .bind(&to)
                .bind(&now)
                .bind(user_id)
                .bind(name)
                .fetch_all(&mut *conn)
                .await?;
                changed.extend(ids);
            }
        }
        NameKind::Genre => {
            let rows: Vec<(String, String)> = sqlx::query_as(
                "SELECT b.id, g.name FROM books b JOIN book_genres bg ON bg.book_id = b.id
                 JOIN genres g ON g.id = bg.genre_id WHERE b.added_by = ? ORDER BY b.id, bg.rowid",
            )
            .bind(user_id)
            .fetch_all(&mut *conn)
            .await?;
            let mut by_book: HashMap<String, Vec<String>> = HashMap::new();
            for (id, name) in rows {
                by_book.entry(id).or_default().push(name);
            }
            by_book.retain(|_, names| names.iter().any(|n| from.contains(n.as_str())));
            for (id, names) in by_book {
                let new: Vec<String> =
                    names.into_iter().map(|n| if from.contains(n.as_str()) { to.clone() } else { n }).collect();
                set_genres(&mut *conn, &id, &new).await?;
                sqlx::query("UPDATE books SET updated_at = ? WHERE id = ?").bind(&now).bind(&id).execute(&mut *conn).await?;
                changed.push(id);
            }
            // Genres sind eine gemeinsame Tabelle ohne Beachtung der Großschreibung. Die Schreibweise
            // darf nur ändern, wer das Genre allein benutzt.
            sqlx::query(
                "UPDATE genres SET name = ?1 WHERE name = ?1 AND NOT EXISTS (
                     SELECT 1 FROM book_genres bg JOIN books b ON b.id = bg.book_id
                     WHERE bg.genre_id = genres.id AND b.added_by IS NOT ?2)",
            )
            .bind(&to)
            .bind(user_id)
            .execute(&mut *conn)
            .await?;
            cleanup_genres(&mut *conn).await?;
        }
    }
    if changed.is_empty() {
        return Err(AppError::NotFound);
    }
    Ok(changed)
}

pub async fn names_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Query(q): Query<NameQuery>,
) -> AppResult<Json<NameList>> {
    let mut conn = state.db.acquire().await?;
    Ok(Json(list_names(&mut conn, user.id, q.kind).await?))
}

pub async fn rename_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<RenameBody>,
) -> AppResult<Json<serde_json::Value>> {
    let mut tx = crate::util::begin_write(&state.db).await?;
    let ids = rename(&mut tx, user.id, &body).await?;
    tx.commit().await?;
    let affected = ids.len();
    spawn_auto_write(&state, user.id, ids).await;
    Ok(Json(serde_json::json!({ "affected": affected })))
}
