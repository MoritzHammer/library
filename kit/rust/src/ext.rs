//! Zugang ohne Anmeldung für Kurzbefehle, Widgets und Home Assistant. Alles davon liegt unter `/ext`, damit am Proxy eine
//! einzige Ausnahme genügt. Unter `/api` bleibt die Anmeldung Pflicht.
//!
//! Ein Schlüssel gehört einem Nutzer, darf nur seine Rechte (`scope`) und ist einzeln widerrufbar. Er steht nur in der
//! Kopfzeile `Authorization: Bearer`, nie in der Adresse, weil Adressen in Protokollen landen.

use std::{net::{IpAddr, SocketAddr}, time::Duration};

use axum::{
    extract::{ConnectInfo, Path, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::Response,
    routing::{delete, get},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{limit::{client_ip, Limit}, secrets::{fingerprint, token}, AppError, AppResult, CurrentUser, Kit};

const MAX_KEYS: i64 = 20;
const REQUESTS: Limit = Limit { name: "ext", max: 120, window: Duration::from_secs(60) };
const FAILURES: Limit = Limit { name: "ext-schluessel", max: 20, window: Duration::from_secs(600) };

#[derive(Debug, Clone, Copy, Serialize)]
struct Scope {
    key: &'static str,
    label: &'static str,
}

/// Was unter `/ext` erreichbar ist. Dazu `ext.routes()` zu den Routen der App nehmen und das Ganze an `app_with_ext` geben.
#[derive(Clone)]
pub struct Ext {
    kit: Kit,
    scopes: Vec<Scope>,
    public: Router,
}

impl Ext {
    pub fn new(kit: Kit) -> Self {
        Self { kit, scopes: Vec::new(), public: Router::new() }
    }

    /// Routen, die nur mit einem Schlüssel mit diesem Recht gehen, z. B. `scope("eintragen", "Einträge anlegen", …)`.
    /// Die Handler nehmen wie sonst `CurrentUser` und sehen damit nur die Daten des Besitzers. Verwaltung gehört nie hierher.
    pub fn scope(mut self, key: &'static str, label: &'static str, routes: Router) -> Self {
        assert!(!key.is_empty() && !key.contains(' ') && self.scopes.iter().all(|s| s.key != key), "Recht „{key}“ ist ungültig oder doppelt");
        self.scopes.push(Scope { key, label });
        self.public = self.public.merge(routes.route_layer(middleware::from_fn_with_state((self.kit.clone(), key), require_key)));
        self
    }

    /// Routen ganz ohne Schlüssel, die sich selbst ausweisen, z. B. Links zum einmaligen Gebrauch (`Notify::links`).
    pub fn open(mut self, routes: Router) -> Self {
        self.public = self.public.merge(routes);
        self
    }

    /// Verwaltung der eigenen Schlüssel, hinter der Anmeldung: `GET`, `POST /keys` und `DELETE /keys/{id}`.
    pub fn routes(&self) -> Router {
        Router::new().route("/keys", get(list).post(create)).route("/keys/{id}", delete(remove)).with_state(self.clone())
    }

    pub(crate) fn into_router(self) -> Router {
        self.public.fallback(|| async { AppError::NotFound }).layer(middleware::from_fn_with_state(self.kit, guard))
    }
}

/// Gilt für alles unter `/ext`: Anfragen zählen, Antworten nirgends speichern.
async fn guard(State(kit): State<Kit>, ConnectInfo(peer): ConnectInfo<SocketAddr>, mut req: Request, next: Next) -> AppResult<Response> {
    let ip = client_ip(&kit.config, peer, req.headers());
    kit.limiter.hit(REQUESTS, Some(ip))?;
    req.extensions_mut().insert(Sender(ip));
    let mut resp = next.run(req).await;
    resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(resp)
}

#[derive(Clone, Copy)]
pub(crate) struct Sender(pub(crate) IpAddr);

async fn require_key(State((kit, scope)): State<(Kit, &'static str)>, mut req: Request, next: Next) -> AppResult<Response> {
    let ip = req.extensions().get::<Sender>().map(|s| s.0);
    kit.limiter.check(FAILURES, ip)?;
    let key = req.headers().get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).map(|k| k.trim().to_string());
    let found: Option<(i64, String, i64, String, Option<String>)> = match &key {
        Some(key) => {
            sqlx::query_as("SELECT k.id, k.scopes, u.id, u.username, u.display_name FROM kit_keys k JOIN users u ON u.id = k.user_id WHERE k.hash = ?")
                .bind(fingerprint(key))
                .fetch_optional(&kit.db)
                .await?
        }
        None => None,
    };
    let Some((id, scopes, user_id, username, display_name)) = found else {
        kit.limiter.hit(FAILURES, ip)?;
        return Err(AppError::Unauthorized("Der Schlüssel fehlt oder gilt nicht mehr.".into()));
    };
    if !scopes.split(' ').any(|s| s == scope) {
        return Err(AppError::Forbidden("Dafür hat der Schlüssel kein Recht.".into()));
    }
    // Höchstens einmal in der Stunde, damit ein Widget nicht bei jeder Abfrage schreibt.
    sqlx::query("UPDATE kit_keys SET last_used_at = unixepoch() WHERE id = ? AND COALESCE(last_used_at, 0) < unixepoch() - 3600").bind(id).execute(&kit.db).await?;
    req.extensions_mut().insert(CurrentUser { id: user_id, username, display_name });
    Ok(next.run(req).await)
}

#[derive(sqlx::FromRow)]
struct KeyRow {
    id: i64,
    name: String,
    scopes: String,
    created_at: i64,
    last_used_at: Option<i64>,
}

/// Zeiten sind Sekunden seit 1970.
async fn list(State(ext): State<Ext>, user: CurrentUser) -> AppResult<Json<Value>> {
    let rows: Vec<KeyRow> = sqlx::query_as("SELECT id, name, scopes, created_at, last_used_at FROM kit_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC")
        .bind(user.id)
        .fetch_all(&ext.kit.db)
        .await?;
    let keys: Vec<Value> = rows
        .into_iter()
        .map(|k| {
            let labels: Vec<_> = ext.scopes.iter().filter(|s| k.scopes.split(' ').any(|have| have == s.key)).map(|s| s.label).collect();
            json!({ "id": k.id, "name": k.name, "scopes": labels, "created_at": k.created_at, "last_used_at": k.last_used_at })
        })
        .collect();
    Ok(Json(json!({ "scopes": ext.scopes, "keys": keys })))
}

#[derive(Deserialize)]
struct NewKey {
    name: String,
    scopes: Vec<String>,
}

/// Der Schlüssel selbst steht nur in dieser einen Antwort.
async fn create(State(ext): State<Ext>, user: CurrentUser, Json(input): Json<NewKey>) -> AppResult<(StatusCode, Json<Value>)> {
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err(AppError::bad("Der Name braucht 1 bis 60 Zeichen."));
    }
    let scopes: Vec<_> = ext.scopes.iter().map(|s| s.key).filter(|key| input.scopes.iter().any(|s| s == key)).collect();
    if scopes.is_empty() || scopes.len() != input.scopes.len() {
        return Err(AppError::bad("Wähle mindestens ein Recht aus."));
    }
    let key = format!("{}_{}", ext.kit.config.app, token()?);
    let done = sqlx::query("INSERT INTO kit_keys (user_id, name, scopes, hash) SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM kit_keys WHERE user_id = ?1) < ?5")
        .bind(user.id)
        .bind(name)
        .bind(scopes.join(" "))
        .bind(fingerprint(&key))
        .bind(MAX_KEYS)
        .execute(&ext.kit.db)
        .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::bad(format!("Mehr als {MAX_KEYS} Schlüssel gehen nicht. Lösche zuerst einen alten.")));
    }
    Ok((StatusCode::CREATED, Json(json!({ "name": name, "key": key }))))
}

async fn remove(State(ext): State<Ext>, user: CurrentUser, Path(id): Path<i64>) -> AppResult<StatusCode> {
    let done = sqlx::query("DELETE FROM kit_keys WHERE id = ? AND user_id = ?").bind(id).bind(user.id).execute(&ext.kit.db).await?;
    if done.rows_affected() == 0 { Err(AppError::NotFound) } else { Ok(StatusCode::NO_CONTENT) }
}
