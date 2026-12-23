//! Zitat-Kategorien: eigene Liste je Nutzer, ein Zitat kann mehrere haben.

use serde::Serialize;
use sqlx::{FromRow, SqliteConnection, SqlitePool};

use crate::error::{AppError, AppResult};

const MAX_NAME_CHARS: usize = 48;
const MAX_PER_QUOTE: usize = 12;
const MAX_PER_USER: usize = 200;

#[derive(Debug, Serialize, FromRow)]
pub struct QuoteCategory {
    pub id: i64,
    pub name: String,
    pub count: i64,
}

/// Räumt Leerzeichen auf, kürzt und entfernt doppelte Namen (Groß- und Kleinschreibung egal).
pub fn normalize_categories<I: IntoIterator<Item = String>>(raw: I) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for name in raw {
        let name: String =
            name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_NAME_CHARS).collect();
        let name = name.trim_end().to_string();
        if !name.is_empty() && !out.iter().any(|o| o.to_lowercase() == name.to_lowercase()) {
            out.push(name);
        }
    }
    out
}

async fn find_or_create(conn: &mut SqliteConnection, user_id: i64, name: &str) -> AppResult<i64> {
    let own: Vec<(i64, String)> = sqlx::query_as("SELECT id, name FROM quote_categories WHERE user_id = ?")
        .bind(user_id)
        .fetch_all(&mut *conn)
        .await?;
    // Vergleich in Rust, weil NOCASE in SQLite keine Umlaute kennt.
    if let Some((id, _)) = own.iter().find(|(_, n)| n.to_lowercase() == name.to_lowercase()) {
        return Ok(*id);
    }
    if own.len() >= MAX_PER_USER {
        return Err(AppError::bad("Du hast schon 200 Kategorien. Bitte lösche erst eine."));
    }
    Ok(sqlx::query_scalar("INSERT INTO quote_categories (user_id, name) VALUES (?, ?) RETURNING id")
        .bind(user_id)
        .bind(name)
        .fetch_one(&mut *conn)
        .await?)
}

/// Ersetzt die Kategorien eines Zitats. Neue Namen kommen in die Liste des Nutzers.
pub(super) async fn set_quote_categories(
    conn: &mut SqliteConnection,
    user_id: i64,
    quote_id: &str,
    names: Vec<String>,
) -> AppResult<()> {
    let names = normalize_categories(names);
    if names.len() > MAX_PER_QUOTE {
        return Err(AppError::bad("Ein Zitat kann höchstens 12 Kategorien haben."));
    }
    sqlx::query("DELETE FROM quote_category_links WHERE quote_id = ?").bind(quote_id).execute(&mut *conn).await?;
    for name in names {
        let id = find_or_create(conn, user_id, &name).await?;
        sqlx::query("INSERT OR IGNORE INTO quote_category_links (quote_id, category_id) VALUES (?, ?)")
            .bind(quote_id)
            .bind(id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

pub async fn list_quote_categories(db: &SqlitePool, user_id: i64) -> AppResult<Vec<QuoteCategory>> {
    let mut rows: Vec<QuoteCategory> = sqlx::query_as(
        "SELECT c.id, c.name, COUNT(l.quote_id) AS count
         FROM quote_categories c LEFT JOIN quote_category_links l ON l.category_id = c.id
         WHERE c.user_id = ? GROUP BY c.id",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    rows.sort_by_key(|c| c.name.to_lowercase());
    Ok(rows)
}

pub async fn add_quote_categories(db: &SqlitePool, user_id: i64, names: Vec<String>) -> AppResult<()> {
    let names = normalize_categories(names);
    if names.is_empty() {
        return Err(AppError::bad("Bitte gib einen Namen ein."));
    }
    let mut tx = crate::util::begin_write(db).await?;
    for name in names {
        find_or_create(&mut tx, user_id, &name).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Benennt um. Gibt es den Namen schon, werden beide Kategorien zusammengelegt.
pub async fn rename_quote_category(db: &SqlitePool, user_id: i64, id: i64, name: String) -> AppResult<()> {
    let name = normalize_categories([name])
        .pop()
        .ok_or_else(|| AppError::bad("Bitte gib einen Namen ein."))?;
    let mut tx = crate::util::begin_write(db).await?;
    let own: Vec<(i64, String)> = sqlx::query_as("SELECT id, name FROM quote_categories WHERE user_id = ?")
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;
    if !own.iter().any(|(i, _)| *i == id) {
        return Err(AppError::NotFound);
    }
    if let Some((target, _)) = own.iter().find(|(i, n)| *i != id && n.to_lowercase() == name.to_lowercase()) {
        sqlx::query(
            "INSERT OR IGNORE INTO quote_category_links (quote_id, category_id)
             SELECT quote_id, ? FROM quote_category_links WHERE category_id = ?",
        )
        .bind(target)
        .bind(id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("DELETE FROM quote_categories WHERE id = ?").bind(id).execute(&mut *tx).await?;
    } else {
        sqlx::query("UPDATE quote_categories SET name = ? WHERE id = ?").bind(&name).bind(id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Löscht die Kategorie. Die Zitate bleiben erhalten.
pub async fn delete_quote_category(db: &SqlitePool, user_id: i64, id: i64) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM quote_categories WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}
