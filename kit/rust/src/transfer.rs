//! Import und Export. Das Kit bringt Ablauf, CSV und Dublettenprüfung mit, die App beschreibt nur ihr Format.
//!
//! Der Import hat zwei Schritte mit derselben Datei: `POST /import/preview` ändert nichts und zeigt, was ankommt.
//! `POST /import` übernimmt alles in einer Transaktion, also ganz oder gar nicht. Zwischen beiden liegt nichts am Server.

use std::{collections::HashSet, future::Future};

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::header,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sqlx::SqliteConnection;

use crate::{begin_write, AppError, AppResult, CurrentUser, Kit};

const MAX_BYTES: usize = 10 * 1024 * 1024;
const MAX_ROWS: usize = 20_000;
/// So viele Zeilen zeigt die Vorschau, gezählt werden alle.
const PREVIEW_ROWS: usize = 200;

/// Die hochgeladene Datei. Nichts daraus ist vertrauenswürdig.
pub struct ImportFile(Bytes);

/// Eine CSV-Datei mit Spaltennamen in der ersten Zeile.
pub struct Table {
    names: Vec<String>,
    pub rows: Vec<Row>,
}

pub struct Row(Vec<String>);

impl ImportFile {
    /// Text als UTF-8 oder UTF-16 mit Kennung, sonst Windows-1252 wie aus älteren Excel-Versionen.
    pub fn text(&self) -> String {
        if let Some((encoding, skip)) = encoding_rs::Encoding::for_bom(&self.0) {
            return encoding.decode_without_bom_handling(&self.0[skip..]).0.into_owned();
        }
        match std::str::from_utf8(&self.0) {
            Ok(text) => text.to_string(),
            Err(_) => encoding_rs::WINDOWS_1252.decode(&self.0).0.into_owned(),
        }
    }

    pub fn json<T: serde::de::DeserializeOwned>(&self) -> AppResult<T> {
        serde_json::from_str(&self.text()).map_err(|_| AppError::bad("Die Datei hat nicht den erwarteten Aufbau."))
    }

    /// Komma, Semikolon oder Tabulator, je nachdem, was in der ersten Zeile am häufigsten steht.
    pub fn csv(&self) -> AppResult<Table> {
        let text = self.text();
        let first = text.lines().next().unwrap_or_default();
        let delimiter = [b',', b';', b'\t'].into_iter().rev().max_by_key(|d| first.bytes().filter(|b| b == d).count()).unwrap_or(b',');
        let mut reader = csv::ReaderBuilder::new().delimiter(delimiter).flexible(true).from_reader(text.as_bytes());
        let broken = |_| AppError::bad("Die Datei ist keine lesbare CSV-Datei.");
        let names = reader.headers().map_err(broken)?.iter().map(|h| h.trim().to_lowercase()).collect();
        let mut rows = Vec::new();
        for record in reader.records().take(MAX_ROWS + 1) {
            rows.push(Row(record.map_err(broken)?.iter().map(|v| unguard(v.trim()).to_string()).collect()));
        }
        Ok(Table { names, rows })
    }
}

impl Table {
    /// Nummer der Spalte, die einen dieser Namen trägt. Groß und klein ist egal.
    pub fn column(&self, names: &[&str]) -> Option<usize> {
        names.iter().find_map(|want| self.names.iter().position(|n| *n == want.to_lowercase()))
    }

    /// Wie `column`, aber die Spalte muss da sein.
    pub fn require(&self, names: &[&str]) -> AppResult<usize> {
        self.column(names).ok_or_else(|| AppError::bad(format!("In der Datei fehlt die Spalte „{}“.", names[0])))
    }
}

impl Row {
    /// Wert einer Spalte. Fehlt sie oder ist sie leer, `None`.
    pub fn get(&self, column: Option<usize>) -> Option<&str> {
        self.0.get(column?).map(String::as_str).filter(|v| !v.is_empty())
    }
}

/// Was die App zu ihrem Format sagen muss. Vorbild: `src/entries.rs` der Vorlage.
pub trait Importer: Clone + Send + Sync + 'static {
    type Item: Send + Sync;

    /// Datei lesen. Eine unbrauchbare Zeile ist `Err` mit dem Grund, sie hält die anderen nicht auf.
    fn parse(&self, file: &ImportFile) -> AppResult<Vec<Result<Self::Item, String>>>;
    /// Titel und Zusatz für die Vorschau.
    fn describe(&self, item: &Self::Item) -> (String, String);
    /// Gleicher Schlüssel heißt Dublette, z. B. Titel und Jahr in Kleinbuchstaben.
    fn key(&self, item: &Self::Item) -> String;
    /// Schlüssel von allem, was dieser Nutzer schon hat.
    fn existing(&self, db: &mut SqliteConnection, user: &CurrentUser) -> impl Future<Output = AppResult<HashSet<String>>> + Send;
    /// Eine Zeile speichern, immer mit `user.id`.
    fn insert(&self, db: &mut SqliteConnection, user: &CurrentUser, item: &Self::Item) -> impl Future<Output = AppResult<()>> + Send;
}

#[derive(Clone)]
struct Import<I> {
    kit: Kit,
    importer: I,
}

pub fn import_routes<I: Importer>(kit: Kit, importer: I) -> Router {
    Router::new()
        .route("/import/preview", post(preview::<I>))
        .route("/import", post(commit::<I>))
        .layer(DefaultBodyLimit::max(MAX_BYTES))
        .with_state(Import { kit, importer })
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    // Reihenfolge der Vorschau: Probleme zuerst, sonst gehen sie in langen Listen unter.
    Error,
    Duplicate,
    New,
}

#[derive(Serialize)]
struct PreviewRow {
    /// Zeile der Datei, gezählt ohne die Kopfzeile.
    row: usize,
    status: Status,
    title: String,
    detail: String,
}

#[derive(Default, Serialize)]
struct Counts {
    new: usize,
    duplicate: usize,
    error: usize,
}

impl Counts {
    fn add(&mut self, status: Status) {
        match status {
            Status::New => self.new += 1,
            Status::Duplicate => self.duplicate += 1,
            Status::Error => self.error += 1,
        }
    }
}

type Judged<T> = Vec<(Status, Result<T, String>)>;

impl<I: Importer> Import<I> {
    fn read(&self, body: Bytes) -> AppResult<Vec<Result<I::Item, String>>> {
        if body.is_empty() {
            return Err(AppError::bad("Die Datei ist leer."));
        }
        let items = self.importer.parse(&ImportFile(body))?;
        if items.is_empty() {
            return Err(AppError::bad("In der Datei steht nichts zum Übernehmen."));
        }
        if items.len() > MAX_ROWS {
            return Err(AppError::bad("Die Datei ist zu lang, höchstens 20.000 Zeilen auf einmal."));
        }
        Ok(items)
    }

    /// Dublette ist auch, was in der Datei selbst doppelt vorkommt.
    fn judge(&self, items: Vec<Result<I::Item, String>>, mut known: HashSet<String>) -> Judged<I::Item> {
        items
            .into_iter()
            .map(|item| {
                let status = match &item {
                    Err(_) => Status::Error,
                    Ok(i) if known.insert(self.importer.key(i)) => Status::New,
                    Ok(_) => Status::Duplicate,
                };
                (status, item)
            })
            .collect()
    }
}

async fn preview<I: Importer>(State(import): State<Import<I>>, user: CurrentUser, body: Bytes) -> AppResult<Json<serde_json::Value>> {
    let items = import.read(body)?;
    let mut db = import.kit.db.acquire().await?;
    let known = import.importer.existing(&mut db, &user).await?;
    let mut counts = Counts::default();
    let mut rows: Vec<PreviewRow> = import
        .judge(items, known)
        .into_iter()
        .enumerate()
        .map(|(i, (status, item))| {
            counts.add(status);
            let (title, detail) = match item {
                Ok(item) => import.importer.describe(&item),
                Err(reason) => (format!("Zeile {}", i + 1), reason),
            };
            PreviewRow { row: i + 1, status, title, detail }
        })
        .collect();
    rows.sort_by_key(|r| (r.status, r.row));
    rows.truncate(PREVIEW_ROWS);
    Ok(Json(serde_json::json!({ "counts": counts, "rows": rows })))
}

#[derive(Deserialize)]
struct CommitQuery {
    /// `true` übernimmt auch Dubletten.
    #[serde(default)]
    duplicates: bool,
}

async fn commit<I: Importer>(
    State(import): State<Import<I>>,
    user: CurrentUser,
    Query(query): Query<CommitQuery>,
    body: Bytes,
) -> AppResult<Json<serde_json::Value>> {
    let items = import.read(body)?;
    let mut tx = begin_write(&import.kit.db).await?;
    // Innerhalb der Transaktion neu geprüft: Seit der Vorschau kann etwas dazugekommen sein.
    let known = import.importer.existing(&mut tx, &user).await?;
    let mut counts = Counts::default();
    let mut added = 0;
    for (status, item) in import.judge(items, known) {
        counts.add(status);
        let Ok(item) = item else { continue };
        if status == Status::New || query.duplicates {
            import.importer.insert(&mut tx, &user, &item).await?;
            added += 1;
        }
    }
    tx.commit().await?;
    Ok(Json(serde_json::json!({ "added": added, "counts": counts })))
}

/// Excel und Calc führen Zellen aus, die so beginnen.
fn risky(value: &str) -> bool {
    value.trim_start_matches('\'').starts_with(['=', '+', '-', '@', '\t', '\r'])
}

/// Ein Hochkomma davor macht aus der Formel Text. Zahlen wie -3,5 bleiben Zahlen.
fn guard(value: &str) -> String {
    let number = value.strip_prefix(['-', '+']).is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit() || b == b',' || b == b'.'));
    if risky(value) && !number { format!("'{value}") } else { value.to_string() }
}

/// Gegenstück beim Einlesen, damit ein eigener Export unverändert zurückkommt.
fn unguard(value: &str) -> &str {
    value.strip_prefix('\'').filter(|rest| risky(rest)).unwrap_or(value)
}

/// CSV zum Herunterladen, mit Semikolon und Kennung für UTF-8, damit deutsches Excel sie richtig öffnet.
/// `name` ohne Endung und Datum.
pub fn csv_download<R>(name: &str, columns: &[&str], rows: R) -> AppResult<Response>
where
    R: IntoIterator<Item = Vec<String>>,
{
    let mut out = csv::WriterBuilder::new().delimiter(b';').from_writer("\u{feff}".as_bytes().to_vec());
    let failed = |err: csv::Error| AppError::Internal(err.into());
    out.write_record(columns).map_err(failed)?;
    for row in rows {
        out.write_record(row.iter().map(|v| guard(v))).map_err(failed)?;
    }
    let body = out.into_inner().map_err(|err| AppError::Internal(anyhow::anyhow!("CSV: {err}")))?;
    Ok(download(name, "csv", "text/csv; charset=utf-8", body))
}

pub fn json_download(name: &str, data: &impl Serialize) -> AppResult<Response> {
    Ok(download(name, "json", "application/json", serde_json::to_vec_pretty(data)?))
}

fn download(name: &str, ext: &str, mime: &str, body: Vec<u8>) -> Response {
    let day = chrono::Local::now().format("%Y-%m-%d");
    // Kopfzeilen vertragen nur einfache Zeichen.
    let name: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect();
    let headers = [
        (header::CONTENT_TYPE, mime.to_string()),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}-{day}.{ext}\"")),
        (header::CACHE_CONTROL, "no-store".to_string()),
    ];
    (headers, body).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table(bytes: &[u8]) -> Table {
        ImportFile(Bytes::copy_from_slice(bytes)).csv().unwrap()
    }

    #[test]
    fn csv_mit_jedem_trenner_und_jeder_kodierung() {
        for bytes in [
            "Titel,Jahr\n\"Müller, Teil 1\",1999\n".as_bytes().to_vec(),
            "\u{feff}Titel;Jahr\r\nMüller, Teil 1;1999\r\n".as_bytes().to_vec(),
            "Titel\tJahr\nMüller, Teil 1\t1999".as_bytes().to_vec(),
            b"Titel;Jahr\nM\xfcller, Teil 1;1999".to_vec(),
        ] {
            let t = table(&bytes);
            let (title, year) = (t.column(&["title", "titel"]), t.column(&["JAHR"]));
            assert_eq!((t.rows[0].get(title), t.rows[0].get(year)), (Some("Müller, Teil 1"), Some("1999")));
        }
        let one = table(b"Titel\nHeat\n");
        assert_eq!(one.rows[0].get(one.column(&["titel"])), Some("Heat"));
        assert_eq!(one.rows[0].get(one.column(&["jahr"])), None);
        assert!(one.require(&["Jahr"]).is_err());
    }

    #[test]
    fn formeln_werden_text_und_kommen_unveraendert_zurueck() {
        for (value, written) in [("=1+1", "'=1+1"), ("@x", "'@x"), ("-3,5", "-3,5"), ("- Titel", "'- Titel"), ("'=x", "''=x"), ("'n Abend", "'n Abend"), ("Heat", "Heat")] {
            assert_eq!(guard(value), written);
            assert_eq!(unguard(written), value);
        }
    }
}
