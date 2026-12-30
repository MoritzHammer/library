//! Papierkorb. Löschen setzt in der App nur `deleted_at`. Hier kommt man an alles Gelöschte heran:
//! zurückholen, endgültig löschen, leeren. Nach 30 Tagen räumt `Nightly::trash` auf.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use serde::Serialize;
use sqlx::AssertSqlSafe;

use crate::{AppError, AppResult, CurrentUser, Kit};

pub const KEEP_DAYS: i64 = 30;

/// Eine Tabelle mit `id INTEGER`, `user_id` und `deleted_at` (UTC, wie in der Vorlage). Was an einer Zeile hängt,
/// verweist mit `ON DELETE CASCADE` auf sie. Alle Namen stehen fest im Programm, nie aus einer Eingabe.
#[derive(Debug, Clone, Copy)]
pub struct TrashKind {
    /// Teil der Adresse, z. B. `eintrag`.
    pub key: &'static str,
    /// Anzeige, z. B. `Eintrag`.
    pub label: &'static str,
    pub table: &'static str,
    /// Spalte mit dem Namen, der im Papierkorb steht.
    pub title: &'static str,
}

#[derive(Serialize, sqlx::FromRow)]
struct TrashItem {
    kind: String,
    label: String,
    id: i64,
    title: String,
    deleted_at: String,
    purge_at: String,
}

#[derive(Clone)]
struct Trash {
    kit: Kit,
    kinds: &'static [TrashKind],
}

impl Trash {
    fn kind(&self, key: &str) -> AppResult<&'static TrashKind> {
        self.kinds.iter().find(|k| k.key == key).ok_or(AppError::NotFound)
    }
}

pub fn trash_routes(kit: Kit, kinds: &'static [TrashKind]) -> Router {
    Router::new()
        .route("/trash", get(list).delete(empty))
        .route("/trash/{kind}/{id}", delete(purge))
        .route("/trash/{kind}/{id}/restore", post(restore))
        .with_state(Trash { kit, kinds })
}

/// Zuletzt Gelöschtes zuerst.
async fn list(State(t): State<Trash>, user: CurrentUser) -> AppResult<Json<Vec<TrashItem>>> {
    let mut items: Vec<TrashItem> = Vec::new();
    for TrashKind { key, label, table, title } in t.kinds {
        let sql = format!(
            "SELECT ?1 AS kind, ?2 AS label, id, {title} AS title, deleted_at,
                    strftime('%Y-%m-%dT%H:%M:%SZ', deleted_at, '+{KEEP_DAYS} days') AS purge_at
             FROM {table} WHERE user_id = ?3 AND deleted_at IS NOT NULL"
        );
        items.extend(sqlx::query_as::<_, TrashItem>(AssertSqlSafe(sql)).bind(key).bind(label).bind(user.id).fetch_all(&t.kit.db).await?);
    }
    items.sort_by(|a, b| (&b.deleted_at, b.id).cmp(&(&a.deleted_at, a.id)));
    Ok(Json(items))
}

async fn restore(State(t): State<Trash>, user: CurrentUser, Path((kind, id)): Path<(String, i64)>) -> AppResult<StatusCode> {
    let table = t.kind(&kind)?.table;
    let sql = format!("UPDATE {table} SET deleted_at = NULL WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL");
    let done = sqlx::query(AssertSqlSafe(sql)).bind(id).bind(user.id).execute(&t.kit.db).await.map_err(|err| {
        if err.as_database_error().is_some_and(|e| e.is_unique_violation()) {
            return AppError::Conflict("Das gibt es inzwischen schon wieder. Lösche zuerst den neuen Eintrag.".into());
        }
        err.into()
    })?;
    if done.rows_affected() == 0 { Err(AppError::NotFound) } else { Ok(StatusCode::NO_CONTENT) }
}

/// Endgültig löschen geht nur mit dem, was schon im Papierkorb liegt.
async fn purge(State(t): State<Trash>, user: CurrentUser, Path((kind, id)): Path<(String, i64)>) -> AppResult<StatusCode> {
    let table = t.kind(&kind)?.table;
    let sql = format!("DELETE FROM {table} WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL");
    let done = sqlx::query(AssertSqlSafe(sql)).bind(id).bind(user.id).execute(&t.kit.db).await?;
    if done.rows_affected() == 0 { Err(AppError::NotFound) } else { Ok(StatusCode::NO_CONTENT) }
}

async fn empty(State(t): State<Trash>, user: CurrentUser) -> AppResult<StatusCode> {
    let mut tx = crate::begin_write(&t.kit.db).await?;
    for TrashKind { table, .. } in t.kinds {
        let sql = format!("DELETE FROM {table} WHERE user_id = ? AND deleted_at IS NOT NULL");
        sqlx::query(AssertSqlSafe(sql)).bind(user.id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Für alle Nutzer, nur aus der nächtlichen Aufgabe.
pub(crate) async fn purge_expired(kit: &Kit, kinds: &[TrashKind]) -> anyhow::Result<()> {
    for TrashKind { table, .. } in kinds {
        let sql = format!("DELETE FROM {table} WHERE deleted_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-{KEEP_DAYS} days')");
        sqlx::query(AssertSqlSafe(sql)).execute(&kit.db).await?;
    }
    Ok(())
}
