//! Wiederherstellen aus dem Papierkorb.
//!
//! Gelöscht: alle gesicherten Zeilen werden wieder eingefügt.
//! Zusammengeführt: Das entfernte Buch entsteht neu, umgezogene Zeilen (Dateien, Zitate, Leselogs …)
//! kommen zurück, und am behaltenen Buch wird nur zurückgenommen, was das Zusammenführen geändert hat
//! und was seitdem unverändert ist. Spätere eigene Änderungen bleiben stehen.

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use sqlx::{AssertSqlSafe, SqliteConnection};

use super::{
    files,
    snapshot::{json_object, parse_row, Link, Row, Schema, Snapshot},
    TrashData,
};
use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::now_iso,
};

struct Db<'a> {
    conn: &'a mut SqliteConnection,
    schema: Schema,
}

fn as_json(row: &Row) -> String {
    Value::Object(row.clone()).to_string()
}

/// `"spalte" IS json_extract(?n, '$.spalte')` für alle Schlüsselspalten.
fn pk_cond(pk: &Row, param: usize) -> String {
    let parts: Vec<String> = pk.keys().map(|c| format!("\"{c}\" IS json_extract(?{param}, '$.{c}')")).collect();
    parts.join(" AND ")
}

impl Db<'_> {
    async fn current(&mut self, table: &str, pk: &Row) -> AppResult<Option<Row>> {
        let sql = format!("SELECT {} FROM \"{table}\" WHERE {}", json_object(&self.schema.cols[table]), pk_cond(pk, 1));
        let raw: Option<String> =
            sqlx::query_scalar(AssertSqlSafe(sql)).bind(as_json(pk)).fetch_optional(&mut *self.conn).await?;
        raw.as_deref().map(parse_row).transpose()
    }

    /// Fügt eine gesicherte Zeile ein. Vorhandene Zeilen bleiben, Zeilen zu inzwischen gelöschten
    /// Regalen, Tags oder Nutzern entfallen. Spalten, die später dazukamen, erhalten ihren Standardwert.
    async fn insert(&mut self, table: &str, row: &Row) -> AppResult<bool> {
        let Some(known) = self.schema.cols.get(table) else { return Ok(false) };
        let cols: Vec<&String> = row.keys().filter(|c| known.contains(c)).collect();
        let values: Vec<String> = cols
            .iter()
            .map(|c| {
                let v = format!("json_extract(?1, '$.{c}')");
                // Optionale Verweise ins Leere werden NULL statt die ganze Zeile zu verhindern.
                let optional = self
                    .schema
                    .fks
                    .iter()
                    .find(|f| f.child == table && &f.from_col == *c && f.on_delete == "SET NULL");
                match optional {
                    Some(f) => format!("(SELECT p.\"{0}\" FROM \"{1}\" p WHERE p.\"{0}\" = {v})", f.to_col, f.parent),
                    None => v,
                }
            })
            .collect();
        let names: Vec<String> = cols.iter().map(|c| format!("\"{c}\"")).collect();
        let sql = format!("INSERT OR IGNORE INTO \"{table}\" ({}) SELECT {}", names.join(", "), values.join(", "));
        match sqlx::query(AssertSqlSafe(sql)).bind(as_json(row)).execute(&mut *self.conn).await {
            Ok(r) => Ok(r.rows_affected() > 0),
            Err(sqlx::Error::Database(e)) if e.is_foreign_key_violation() => Ok(false),
            Err(e) => Err(e.into()),
        }
    }

    async fn set(&mut self, table: &str, pk: &Row, values: &Row) -> AppResult<()> {
        if values.is_empty() {
            return Ok(());
        }
        let sets: Vec<String> = values.keys().map(|c| format!("\"{c}\" = json_extract(?1, '$.{c}')")).collect();
        let sql = format!("UPDATE OR IGNORE \"{table}\" SET {} WHERE {}", sets.join(", "), pk_cond(pk, 2));
        sqlx::query(AssertSqlSafe(sql)).bind(as_json(values)).bind(as_json(pk)).execute(&mut *self.conn).await?;
        Ok(())
    }

    async fn delete(&mut self, table: &str, pk: &Row) -> AppResult<()> {
        let sql = format!("DELETE FROM \"{table}\" WHERE {}", pk_cond(pk, 1));
        sqlx::query(AssertSqlSafe(sql)).bind(as_json(pk)).execute(&mut *self.conn).await?;
        Ok(())
    }

    /// Setzt Verweise zurück, die beim Löschen auf NULL fielen oder zum behaltenen Buch umzogen.
    async fn relink(&mut self, links: &[Link], keep_id: Option<&str>) -> AppResult<()> {
        for l in links {
            let sql = format!(
                "UPDATE OR IGNORE \"{0}\" SET \"{1}\" = json_extract(?1, '$.v')
                 WHERE {2} AND (\"{1}\" IS NULL OR \"{1}\" = ?3)",
                l.table,
                l.col,
                pk_cond(&l.pk, 2)
            );
            let value = Value::Object(Row::from_iter([("v".to_string(), l.value.clone())])).to_string();
            let res = sqlx::query(AssertSqlSafe(sql))
                .bind(value)
                .bind(as_json(&l.pk))
                .bind(keep_id)
                .execute(&mut *self.conn)
                .await;
            match res {
                Err(sqlx::Error::Database(e)) if e.is_foreign_key_violation() => {}
                other => {
                    other?;
                }
            }
        }
        Ok(())
    }

    async fn restore_genres(&mut self, snap: &Snapshot) -> AppResult<()> {
        for name in &snap.genres {
            sqlx::query("INSERT INTO genres (name) VALUES (?) ON CONFLICT(name) DO NOTHING")
                .bind(name)
                .execute(&mut *self.conn)
                .await?;
            sqlx::query("INSERT OR IGNORE INTO book_genres (book_id, genre_id) SELECT ?, id FROM genres WHERE name = ?")
                .bind(&snap.book_id)
                .bind(name)
                .execute(&mut *self.conn)
                .await?;
        }
        Ok(())
    }

    /// Gruppen von Ausgaben. Hat sich eine Gruppe durch das Löschen aufgelöst, kommen auch die
    /// Zuordnungen der übrigen Ausgaben zurück.
    async fn restore_works(&mut self, snap: &Snapshot) -> AppResult<()> {
        let mut revived: HashSet<String> = HashSet::new();
        for w in &snap.works {
            if self.insert("works", w).await? {
                revived.insert(w.get("id").map(Value::to_string).unwrap_or_default());
            }
        }
        for wb in &snap.work_books {
            let own = wb.get("book_id").and_then(Value::as_str) == Some(&snap.book_id);
            let back = revived.contains(&wb.get("work_id").map(Value::to_string).unwrap_or_default());
            if own || back {
                self.insert("work_books", wb).await?;
            }
        }
        sqlx::query("DELETE FROM works WHERE (SELECT COUNT(*) FROM work_books w WHERE w.work_id = works.id) < 2")
            .execute(&mut *self.conn)
            .await?;
        Ok(())
    }

    /// Nimmt das Zusammenführen zurück. Gibt `true` zurück, wenn das behaltene Buch sein
    /// übernommenes Cover wieder verliert.
    async fn undo_merge(&mut self, drop: &Snapshot, before: &Snapshot, after: &Snapshot) -> AppResult<bool> {
        let keep_id = after.book_id.as_str();
        let after_rows: HashMap<String, &Row> =
            after.rows.iter().map(|r| (self.schema.key(&r.table, &r.row), &r.row)).collect();
        let before_rows: HashMap<String, &Row> =
            before.rows.iter().map(|r| (self.schema.key(&r.table, &r.row), &r.row)).collect();
        let mut moved: HashSet<String> = HashSet::new();

        for rec in &drop.rows {
            let key = self.schema.key(&rec.table, &rec.row);
            let pk = self.schema.pk_of(&rec.table, &rec.row);
            if after_rows.contains_key(&key) {
                moved.insert(key);
                // Umgezogene Zeile: nur die Zuordnung zurückdrehen. Fehlt sie heute oder gehört sie
                // inzwischen zu einem anderen Buch, war das eine spätere Entscheidung des Nutzers.
                let Some(now) = self.current(&rec.table, &pk).await? else { continue };
                let back: Row = self
                    .schema
                    .fks
                    .iter()
                    .filter(|f| f.child == rec.table && f.parent == "books")
                    .filter(|f| now.get(&f.from_col).and_then(Value::as_str) == Some(keep_id))
                    .filter_map(|f| rec.row.get(&f.from_col).map(|v| (f.from_col.clone(), v.clone())))
                    .collect();
                self.set(&rec.table, &pk, &back).await?;
            } else {
                self.insert(&rec.table, &rec.row).await?;
            }
        }
        self.restore_genres(drop).await?;
        self.relink(&drop.links, Some(keep_id)).await?;

        let mut cover_gone = false;
        for rec in &after.rows {
            let key = self.schema.key(&rec.table, &rec.row);
            if moved.contains(&key) {
                continue;
            }
            let pk = self.schema.pk_of(&rec.table, &rec.row);
            let Some(now) = self.current(&rec.table, &pk).await? else { continue };
            match before_rows.get(&key) {
                Some(old) => {
                    let mut back: Row = rec
                        .row
                        .iter()
                        .filter(|(c, v)| c.as_str() != "updated_at" && old.get(*c) != Some(*v) && now.get(*c) == Some(*v))
                        .map(|(c, _)| (c.clone(), old.get(c).cloned().unwrap_or(Value::Null)))
                        .collect();
                    if rec.table == "books" {
                        // Die Version zählt nie zurück, sonst zeigt der Browser ein altes Cover aus dem Cache.
                        if back.remove("cover_version").is_some() {
                            cover_gone = back.contains_key("has_cover");
                            let v = now.get("cover_version").and_then(Value::as_i64).unwrap_or(0);
                            back.insert("cover_version".into(), Value::from(v + 1));
                        } else {
                            back.remove("has_cover");
                        }
                    }
                    self.set(&rec.table, &pk, &back).await?;
                }
                // Vom Zusammenführen ergänzt (Regal, Tag, Jahresziel …) und seitdem unverändert.
                None if now == rec.row => self.delete(&rec.table, &pk).await?,
                None => {}
            }
        }
        for rec in &before.rows {
            if !after_rows.contains_key(&self.schema.key(&rec.table, &rec.row)) {
                self.insert(&rec.table, &rec.row).await?;
            }
        }
        for name in after.genres.iter().filter(|g| !before.genres.contains(g)) {
            sqlx::query("DELETE FROM book_genres WHERE book_id = ? AND genre_id = (SELECT id FROM genres WHERE name = ?)")
                .bind(keep_id)
                .bind(name)
                .execute(&mut *self.conn)
                .await?;
        }
        // Werk: Hat das behaltene Buch die Gruppe erst übernommen, gibt es sie zurück.
        if before.works.is_empty() && !after.works.is_empty() {
            for wb in after.work_books.iter().filter(|w| w.get("book_id").and_then(Value::as_str) == Some(keep_id)) {
                let pk = self.schema.pk_of("work_books", wb);
                // Erst die andere Ausgabe einfügen, sonst löst der Trigger eine Zweiergruppe auf.
                self.restore_works(drop).await?;
                self.delete("work_books", &pk).await?;
            }
        }
        self.restore_works(drop).await?;
        Ok(cover_gone)
    }
}

/// Stellt einen Eintrag wieder her. Gibt (Buch-ID, Titel) zurück.
pub(super) async fn run(state: &AppState, user_id: i64, trash_id: &str) -> AppResult<(String, String)> {
    let mut tx = crate::util::begin_write(&state.db).await?;
    let row: Option<(String, String, String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT book_id, title, snapshot, keep_id, keep_title FROM book_trash WHERE id = ? AND user_id = ?")
            .bind(trash_id)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
    let (book_id, title, raw, keep_id, keep_title) = row.ok_or(AppError::NotFound)?;
    let data: TrashData = serde_json::from_str(&raw).map_err(|e| AppError::Internal(e.into()))?;

    if let Some(keep) = &keep_id {
        let exists: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM books WHERE id = ?").bind(keep).fetch_optional(&mut *tx).await?;
        if exists.is_none() {
            let in_trash: Option<i64> = sqlx::query_scalar("SELECT 1 FROM book_trash WHERE book_id = ? AND user_id = ?")
                .bind(keep)
                .bind(user_id)
                .fetch_optional(&mut *tx)
                .await?;
            let name = keep_title.unwrap_or_default();
            return Err(AppError::bad(if in_trash.is_some() {
                format!("Stelle zuerst „{name}“ wieder her. Dort liegen die Dateien dieses Buchs.")
            } else {
                format!("„{name}“ gibt es nicht mehr. Das Zusammenführen lässt sich deshalb nicht rückgängig machen.")
            }));
        }
    }

    let schema = Schema::load(&mut tx).await?;
    let mut db = Db { conn: &mut tx, schema };
    let mut cover_gone = false;
    match (&data.keep_before, &data.keep_after) {
        (Some(before), Some(after)) => cover_gone = db.undo_merge(&data.book, before, after).await?,
        _ => {
            for rec in &data.book.rows {
                db.insert(&rec.table, &rec.row).await?;
            }
            db.restore_genres(&data.book).await?;
            db.relink(&data.book.links, None).await?;
            db.restore_works(&data.book).await?;
        }
    }
    let back: Option<i64> =
        sqlx::query_scalar("SELECT 1 FROM books WHERE id = ?").bind(&book_id).fetch_optional(&mut *tx).await?;
    if back.is_none() {
        return Err(AppError::Internal(anyhow::anyhow!("Buch {book_id} ließ sich nicht wiederherstellen")));
    }
    sqlx::query("UPDATE books SET updated_at = ? WHERE id IN (?, ?)")
        .bind(now_iso())
        .bind(&book_id)
        .bind(&keep_id)
        .execute(&mut *tx)
        .await?;
    crate::books::cleanup_genres(&mut tx).await?;
    sqlx::query("DELETE FROM book_trash WHERE id = ?").bind(trash_id).execute(&mut *tx).await?;

    let moves = files::unstash(state, trash_id).await?;
    if let Err(err) = tx.commit().await {
        files::undo(&moves);
        return Err(err.into());
    }
    files::remove(state, trash_id).await;
    if let (true, Some(keep)) = (cover_gone, &keep_id) {
        crate::covers::remove_cover_files(state, keep).await;
    }
    Ok((book_id, title))
}
