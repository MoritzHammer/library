//! Sichtbarkeit von Büchern bei mehreren Nutzern (strikte Isolation, Teilen nur per Opt-in).
//!
//! Regeln:
//! - Ein Buch gehört dem Nutzer in `books.added_by`.
//! - Standard ist privat: Andere Nutzer sehen und öffnen es nicht (Antwort 404, nicht 403,
//!   damit die Existenz fremder Bücher nicht verraten wird).
//! - Gibt der Besitzer das Buch frei (`books.shared = 1`), können andere es ansehen,
//!   lesen und herunterladen. Ändern, löschen und zusammenführen darf nur der Besitzer
//!   (bei Büchern ohne Besitzer: der Admin).
//! - Bibliothek, Suche, Statistik, Empfehlungen, Exporte und OPDS liefern ohne ausdrückliche
//!   Filterwahl nur eigene Bücher.
//!
//! Nutzer-IDs sind `i64` und werden direkt in SQL-Fragmente formatiert; das ist
//! injektionssicher und erspart eine feste Reihenfolge der Bind-Parameter.

use sqlx::SqlitePool;

use crate::{
    auth::CurrentUser,
    config::Config,
    error::{AppError, AppResult},
};

/// Bedingung: das Buch gehört `user_id`.
pub fn own(alias: &str, user_id: i64) -> String {
    format!("{alias}.added_by = {user_id}")
}

/// Bedingung: `user_id` darf das Buch öffnen (eigenes oder freigegebenes Buch).
pub fn accessible(alias: &str, user_id: i64) -> String {
    format!("({alias}.added_by = {user_id} OR {alias}.shared = 1)")
}

/// Bedingung für die Bibliotheksansicht nach gewähltem Filter.
pub fn scope_clause(scope: Scope, alias: &str, user_id: i64) -> String {
    match scope {
        Scope::Mine => own(alias, user_id),
        // Nur fremde, freigegebene Bücher; Bücher ohne Besitzer zählen als freigegeben.
        Scope::Shared => format!("({alias}.shared = 1 AND ({alias}.added_by IS NULL OR {alias}.added_by != {user_id}))"),
        Scope::All => accessible(alias, user_id),
    }
}

/// Filterwahl der Bibliotheksansicht. Standard ist `Mine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Scope {
    #[default]
    Mine,
    Shared,
    All,
}

impl Scope {
    pub fn parse(raw: Option<&str>) -> AppResult<Self> {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            None | Some("") | Some("mine") => Ok(Scope::Mine),
            Some("shared") => Ok(Scope::Shared),
            Some("all") => Ok(Scope::All),
            Some(_) => Err(AppError::bad("Ungültiger Filter (erlaubt: mine, shared, all).")),
        }
    }
}

/// Wirft 404, wenn `user_id` das Buch nicht öffnen darf (nicht vorhanden, fremd und nicht freigegeben).
pub async fn ensure_accessible(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    let sql = format!("SELECT 1 FROM books b WHERE b.id = ? AND {}", accessible("b", user_id));
    let hit: Option<i64> = sqlx::query_scalar(&sql).bind(book_id).fetch_optional(db).await?;
    hit.map(|_| ()).ok_or(AppError::NotFound)
}

/// Behält nur die IDs, die der Nutzer öffnen darf (Reihenfolge bleibt erhalten).
pub async fn filter_accessible(db: &SqlitePool, user_id: i64, ids: &[String]) -> AppResult<Vec<String>> {
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if ensure_accessible(db, user_id, id).await.is_ok() {
            out.push(id.clone());
        }
    }
    Ok(out)
}

/// Wirft 404, wenn das Buch für den Nutzer unsichtbar ist, und 403, wenn es sichtbar,
/// aber nicht änderbar ist (freigegebenes Buch eines anderen Nutzers).
pub async fn ensure_owner(db: &SqlitePool, cfg: &Config, user: &CurrentUser, book_id: &str) -> AppResult<()> {
    let row: Option<(Option<i64>, i64)> = sqlx::query_as("SELECT added_by, shared FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    let (owner, shared) = row.ok_or(AppError::NotFound)?;
    match owner {
        Some(o) if o == user.id => Ok(()),
        // Ohne Besitzer darf nur der Admin ändern.
        None if shared == 1 && cfg.is_admin(&user.username) => Ok(()),
        _ if shared == 1 => Err(AppError::Forbidden(
            "Nur der Besitzer darf dieses Buch ändern oder löschen.".into(),
        )),
        _ => Err(AppError::NotFound),
    }
}

/// Gibt ein eigenes Buch frei oder macht es wieder privat.
pub async fn set_shared(db: &SqlitePool, cfg: &Config, user: &CurrentUser, book_id: &str, shared: bool) -> AppResult<()> {
    ensure_owner(db, cfg, user, book_id).await?;
    sqlx::query("UPDATE books SET shared = ?, updated_at = ? WHERE id = ?")
        .bind(shared as i64)
        .bind(crate::util::now_iso())
        .bind(book_id)
        .execute(db)
        .await?;
    Ok(())
}
