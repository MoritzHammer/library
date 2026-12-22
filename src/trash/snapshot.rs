//! Sichert alle Datenbankzeilen, die an einem Buch hängen.
//!
//! Die Tabellen werden aus den Fremdschlüsseln gelesen, nicht aufgezählt: Neue Tabellen mit
//! `REFERENCES books(id)` sind damit automatisch im Papierkorb enthalten.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::{AssertSqlSafe, SqliteConnection};

use crate::error::{AppError, AppResult};

/// Ohne Wert nach dem Löschen: alte Nacht-Jobs und das Kurzzeit-Protokoll für „Rückgängig“.
/// Genres werden nach Namen gesichert, weil unbenutzte Genres gelöscht werden.
/// Werke löst ein Trigger auf und brauchen deshalb eigene Behandlung.
const SKIP: &[&str] = &["nightly_jobs", "book_undo_log", "book_genres", "works", "work_books"];

pub(super) type Row = Map<String, Value>;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Rec {
    pub table: String,
    pub row: Row,
}

/// Verweis, den das Löschen auf NULL setzt (ON DELETE SET NULL).
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Link {
    pub table: String,
    pub col: String,
    pub pk: Row,
    pub value: Value,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Snapshot {
    pub book_id: String,
    /// Eltern vor Kindern; die erste Zeile ist das Buch selbst.
    pub rows: Vec<Rec>,
    pub links: Vec<Link>,
    pub genres: Vec<String>,
    pub works: Vec<Row>,
    /// Zuordnungen aller Ausgaben dieser Werke, auch der anderen Bücher.
    pub work_books: Vec<Row>,
}

impl Snapshot {
    pub(super) fn book_row(&self) -> &Row {
        &self.rows[0].row
    }

    pub(super) fn book_text(&self, col: &str) -> String {
        self.book_row().get(col).and_then(Value::as_str).unwrap_or_default().to_string()
    }

    fn files(&self) -> impl Iterator<Item = &Row> {
        self.rows.iter().filter(|r| r.table == "book_files").map(|r| &r.row)
    }

    pub(super) fn file_totals(&self) -> (i64, i64) {
        self.files().fold((0, 0), |(n, s), f| (n + 1, s + f.get("file_size").and_then(Value::as_i64).unwrap_or(0)))
    }

    /// Pfade unter books/: Dateien und ihre Original-Sicherungen.
    pub(super) fn file_paths(&self) -> Vec<String> {
        self.files()
            .flat_map(|f| ["file_path", "original_path"].map(|c| f.get(c).and_then(Value::as_str).map(String::from)))
            .flatten()
            .collect()
    }
}

#[derive(sqlx::FromRow, Clone)]
pub(super) struct Fk {
    pub child: String,
    pub parent: String,
    pub from_col: String,
    pub to_col: String,
    pub on_delete: String,
}

#[derive(Default)]
pub(super) struct Schema {
    pub fks: Vec<Fk>,
    pub cols: HashMap<String, Vec<String>>,
    pub pks: HashMap<String, Vec<String>>,
}

impl Schema {
    pub async fn load(conn: &mut SqliteConnection) -> AppResult<Self> {
        let fks: Vec<Fk> = sqlx::query_as(
            "SELECT m.name AS child, f.\"table\" AS parent, f.\"from\" AS from_col,
                    COALESCE(f.\"to\", 'id') AS to_col, f.on_delete AS on_delete
             FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f
             WHERE m.type = 'table'",
        )
        .fetch_all(&mut *conn)
        .await?;
        let info: Vec<(String, String, i64)> = sqlx::query_as(
            "SELECT m.name, c.name, c.pk FROM sqlite_master m JOIN pragma_table_info(m.name) c
             WHERE m.type = 'table' ORDER BY m.name, c.cid",
        )
        .fetch_all(&mut *conn)
        .await?;
        let mut s = Schema { fks, ..Default::default() };
        for (table, col, pk) in info {
            if pk > 0 {
                s.pks.entry(table.clone()).or_default().push(col.clone());
            }
            s.cols.entry(table).or_default().push(col);
        }
        Ok(s)
    }

    pub fn pk_of(&self, table: &str, row: &Row) -> Row {
        self.pks
            .get(table)
            .into_iter()
            .flatten()
            .map(|c| (c.clone(), row.get(c).cloned().unwrap_or(Value::Null)))
            .collect()
    }

    pub fn key(&self, table: &str, row: &Row) -> String {
        format!("{table}:{}", Value::Object(self.pk_of(table, row)))
    }
}

pub(super) fn json_object(cols: &[String]) -> String {
    let args: Vec<String> = cols.iter().map(|c| format!("'{c}', \"{c}\"")).collect();
    format!("json_object({})", args.join(", "))
}

pub(super) fn parse_row(raw: &str) -> AppResult<Row> {
    serde_json::from_str(raw).map_err(|e| AppError::Internal(e.into()))
}

async fn select_rows(conn: &mut SqliteConnection, table: &str, cols: &[String], col: &str, values: &[Value]) -> AppResult<Vec<Row>> {
    let sql = format!(
        "SELECT {} FROM \"{table}\" WHERE \"{col}\" IN (SELECT value FROM json_each(?))",
        json_object(cols)
    );
    let raw: Vec<String> = sqlx::query_scalar(AssertSqlSafe(sql))
        .bind(Value::from(values.to_vec()).to_string())
        .fetch_all(conn)
        .await?;
    raw.iter().map(|r| parse_row(r)).collect()
}

/// Liest das Buch mit allem, was beim Löschen mitgeht. `None`, wenn es das Buch nicht gibt.
pub(super) async fn capture(conn: &mut SqliteConnection, book_id: &str) -> AppResult<Option<Snapshot>> {
    let schema = Schema::load(conn).await?;
    let id = [Value::from(book_id)];
    let book = select_rows(conn, "books", &schema.cols["books"], "id", &id).await?;
    if book.is_empty() {
        return Ok(None);
    }
    let mut snap = Snapshot {
        book_id: book_id.to_string(),
        rows: Vec::new(),
        links: Vec::new(),
        genres: sqlx::query_scalar(
            "SELECT g.name FROM genres g JOIN book_genres bg ON bg.genre_id = g.id WHERE bg.book_id = ? ORDER BY bg.rowid",
        )
        .bind(book_id)
        .fetch_all(&mut *conn)
        .await?,
        works: Vec::new(),
        work_books: Vec::new(),
    };

    let mut seen: HashSet<String> = HashSet::new();
    let mut queue: VecDeque<(String, Vec<Row>)> = VecDeque::from([("books".to_string(), book)]);
    while let Some((table, rows)) = queue.pop_front() {
        let fresh: Vec<Row> = rows.into_iter().filter(|r| seen.insert(schema.key(&table, r))).collect();
        if fresh.is_empty() {
            continue;
        }
        for fk in schema.fks.iter().filter(|f| f.parent == table && !SKIP.contains(&f.child.as_str())) {
            let values: Vec<Value> = fresh.iter().filter_map(|r| r.get(&fk.to_col)).filter(|v| !v.is_null()).cloned().collect();
            let found = select_rows(conn, &fk.child, &schema.cols[&fk.child], &fk.from_col, &values).await?;
            if fk.on_delete == "CASCADE" {
                queue.push_back((fk.child.clone(), found));
            } else {
                snap.links.extend(found.into_iter().map(|r| Link {
                    table: fk.child.clone(),
                    col: fk.from_col.clone(),
                    pk: schema.pk_of(&fk.child, &r),
                    value: r.get(&fk.from_col).cloned().unwrap_or(Value::Null),
                }));
            }
        }
        snap.rows.extend(fresh.into_iter().map(|row| Rec { table: table.clone(), row }));
    }

    let own = select_rows(conn, "work_books", &schema.cols["work_books"], "book_id", &id).await?;
    let work_ids: Vec<Value> = own.iter().filter_map(|r| r.get("work_id")).cloned().collect();
    snap.works = select_rows(conn, "works", &schema.cols["works"], "id", &work_ids).await?;
    snap.work_books = select_rows(conn, "work_books", &schema.cols["work_books"], "work_id", &work_ids).await?;
    Ok(Some(snap))
}
