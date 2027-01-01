//! Regale als öffentliche Seite: Ein Nutzer wählt aus, was er teilt, und verschickt den Link.
//!
//! Was sich teilen lässt, entscheidet die App. `what` ist ihre eigene Kennung, z. B. `jahr/2026` oder `liste/7`, und `load`
//! baut daraus das Regal. Es läuft bei jedem Aufruf mit dem Besitzer des Links: Die Seite ist immer aktuell, und was er
//! selbst nicht mehr sieht, steht auch dort nicht. Nach außen geht nur, was in `Shelf` steht, also nie eine Notiz.

use std::{future::Future, pin::Pin, sync::Arc};

use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderName, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{delete, get},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{secrets::{fingerprint, token}, AppError, AppResult, CurrentUser, Kit};

const PAGE: &str = include_str!("share.html");
const MAX_SHARES: i64 = 200;
const MAX_WHAT: usize = 200;

/// Aussehen der Werke im Regal.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    /// Buchrücken, so breit wie der Umfang.
    #[default]
    Book,
    /// DVD-Hüllen für Filme und Serien.
    Dvd,
}

/// Inhalt der Seite, dieselben Felder wie bei `mountShelf` in `shelf.js`.
#[derive(Debug, Clone, Serialize)]
pub struct Shelf {
    /// Steht klein über dem Titel, z. B. der Name des Besitzers.
    pub owner: Option<String>,
    pub title: String,
    /// Steht groß rechts, z. B. das Jahr.
    pub mark: Option<String>,
    /// Einheit des Umfangs, z. B. „Seiten“ oder „Minuten“.
    pub unit: &'static str,
    pub look: Look,
    /// Einzahl und Mehrzahl, z. B. `["Film", "Filme"]`.
    pub nouns: [&'static str; 2],
    pub items: Vec<ShelfItem>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ShelfItem {
    pub id: String,
    pub title: String,
    pub by: Option<String>,
    /// Bestimmt die Breite des Rückens.
    pub size: Option<i64>,
    /// 1 bis 10, 10 bekommt das Lesezeichen.
    pub rating: Option<i64>,
    /// Adresse des Bildes. Sie muss ohne Anmeldung erreichbar sein, also aus `img_sources` oder unter `/ext`.
    pub cover: Option<String>,
    pub note: Option<String>,
}

type Load = Arc<dyn Fn(Kit, i64, String) -> Pin<Box<dyn Future<Output = AppResult<Shelf>> + Send>> + Send + Sync>;

/// `Shares::new(kit, |kit, user_id, what| async move { … })`. Dazu `.merge(shares.routes())` unter `/api` und
/// `Ext::open(shares.links())` für die öffentliche Seite unter `/ext/regal/{token}`.
#[derive(Clone)]
pub struct Shares {
    kit: Kit,
    load: Load,
}

impl Shares {
    /// `load` antwortet mit `AppError::NotFound`, wenn es `what` bei diesem Nutzer nicht gibt.
    pub fn new<F, Fut>(kit: Kit, load: F) -> Self
    where
        F: Fn(Kit, i64, String) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = AppResult<Shelf>> + Send + 'static,
    {
        Self { kit, load: Arc::new(move |kit, user, what| Box::pin(load(kit, user, what))) }
    }

    /// Hinter der Anmeldung: `GET` und `POST /shares`, `DELETE /shares/{id}`, Vorschau unter `GET /shares/vorschau?what=`.
    pub fn routes(&self) -> Router {
        Router::new().route("/shares", get(list).post(create)).route("/shares/vorschau", get(preview)).route("/shares/{id}", delete(remove)).with_state(self.clone())
    }

    /// Öffentlich: die Seite und ihre Daten.
    pub fn links(&self) -> Router {
        Router::new().route("/regal/{token}", get(page)).route("/regal/{token}/daten", get(data)).with_state(self.clone())
    }

    async fn shelf(&self, token: &str) -> AppResult<Shelf> {
        let found: Option<(i64, String)> =
            sqlx::query_as("SELECT user_id, what FROM kit_shares WHERE hash = ?").bind(fingerprint(token)).fetch_optional(&self.kit.db).await?;
        let (user, what) = found.ok_or(AppError::NotFound)?;
        (self.load)(self.kit.clone(), user, what).await
    }
}

fn purpose(user: i64) -> String {
    format!("regal/{user}")
}

#[derive(sqlx::FromRow)]
struct Row {
    id: i64,
    what: String,
    sealed: String,
    created_at: i64,
}

impl Row {
    /// Ohne lesbaren Schlüssel fehlt nur der Pfad. Der Link selbst geht weiter und lässt sich zurückziehen.
    fn out(&self, kit: &Kit, user: i64) -> Value {
        let path = kit.secrets.open(&purpose(user), &self.sealed).ok().map(|token| format!("/ext/regal/{token}"));
        json!({ "id": self.id, "what": self.what, "path": path, "created_at": self.created_at })
    }
}

async fn list(State(shares): State<Shares>, user: CurrentUser) -> AppResult<Json<Vec<Value>>> {
    let rows: Vec<Row> = sqlx::query_as("SELECT id, what, sealed, created_at FROM kit_shares WHERE user_id = ? ORDER BY created_at DESC, id DESC")
        .bind(user.id)
        .fetch_all(&shares.kit.db)
        .await?;
    Ok(Json(rows.iter().map(|row| row.out(&shares.kit, user.id)).collect()))
}

#[derive(Deserialize)]
struct What {
    what: String,
}

async fn preview(State(shares): State<Shares>, user: CurrentUser, Query(input): Query<What>) -> AppResult<Json<Shelf>> {
    Ok(Json((shares.load)(shares.kit.clone(), user.id, input.what).await?))
}

/// Gibt es für dasselbe schon einen Link, bleibt es bei dem.
async fn create(State(shares): State<Shares>, user: CurrentUser, Json(input): Json<What>) -> AppResult<Json<Value>> {
    let kit = &shares.kit;
    if input.what.is_empty() || input.what.len() > MAX_WHAT {
        return Err(AppError::bad("Das lässt sich nicht teilen."));
    }
    (shares.load)(kit.clone(), user.id, input.what.clone()).await?;
    let token = token()?;
    sqlx::query(
        "INSERT INTO kit_shares (user_id, what, hash, sealed) SELECT ?1, ?2, ?3, ?4
         WHERE (SELECT COUNT(*) FROM kit_shares WHERE user_id = ?1) < ?5 ON CONFLICT (user_id, what) DO NOTHING",
    )
    .bind(user.id)
    .bind(&input.what)
    .bind(fingerprint(&token))
    .bind(kit.secrets.seal(&purpose(user.id), &token)?)
    .bind(MAX_SHARES)
    .execute(&kit.db)
    .await?;
    let row: Option<Row> = sqlx::query_as("SELECT id, what, sealed, created_at FROM kit_shares WHERE user_id = ? AND what = ?")
        .bind(user.id)
        .bind(&input.what)
        .fetch_optional(&kit.db)
        .await?;
    let row = row.ok_or_else(|| AppError::bad(format!("Mehr als {MAX_SHARES} Links gehen nicht. Ziehe zuerst einen alten zurück.")))?;
    Ok(Json(row.out(kit, user.id)))
}

async fn remove(State(shares): State<Shares>, user: CurrentUser, Path(id): Path<i64>) -> AppResult<StatusCode> {
    let done = sqlx::query("DELETE FROM kit_shares WHERE id = ? AND user_id = ?").bind(id).bind(user.id).execute(&shares.kit.db).await?;
    if done.rows_affected() == 0 { Err(AppError::NotFound) } else { Ok(StatusCode::NO_CONTENT) }
}

fn escape(raw: &str) -> String {
    raw.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Titel und Anzahl stehen schon im HTML, damit Messenger eine Vorschau zeigen. Bei einem toten Link kommt dieselbe Seite
/// mit 404, den Hinweis dazu schreibt `shelf-page.js`.
async fn page(State(shares): State<Shares>, Path(token): Path<String>) -> AppResult<Response> {
    let (status, title, text) = match shares.shelf(&token).await {
        Ok(shelf) => {
            let title = [Some(shelf.title), shelf.mark].into_iter().flatten().collect::<Vec<_>>().join(" ");
            let title = shelf.owner.map_or(title.clone(), |owner| format!("{owner}: {title}"));
            (StatusCode::OK, title, format!("{} {}", shelf.items.len(), shelf.nouns[usize::from(shelf.items.len() != 1)]))
        }
        Err(AppError::NotFound) => (StatusCode::NOT_FOUND, "Regal".to_string(), String::new()),
        Err(err) => return Err(err),
    };
    // Der Titel kommt zuletzt, sonst könnte darin selbst ein Platzhalter stehen.
    let html = PAGE.replace("{{text}}", &escape(&text)).replace("{{title}}", &escape(&title));
    // no-referrer: Der Link ist das Geheimnis und darf nicht bei fremden Bildservern landen.
    let headers = [(header::REFERRER_POLICY, "no-referrer"), (HeaderName::from_static("x-robots-tag"), "noindex, nofollow")];
    Ok((status, headers, Html(html)).into_response())
}

async fn data(State(shares): State<Shares>, Path(token): Path<String>) -> AppResult<Json<Shelf>> {
    Ok(Json(shares.shelf(&token).await?))
}
