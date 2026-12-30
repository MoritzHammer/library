use std::net::SocketAddr;

use axum::{
    extract::{ConnectInfo, FromRequestParts, Request, State},
    http::{header, request::Parts, HeaderMap, HeaderValue, Method},
    middleware::Next,
    response::Response,
};

use crate::{secrets::fingerprint, AppError, AppResult, AuthMode, Kit};

/// Der angemeldete Nutzer. Jede Abfrage auf Nutzerdaten filtert nach `id`.
#[derive(Debug, Clone)]
pub struct CurrentUser {
    pub id: i64,
    pub username: String,
    pub display_name: Option<String>,
}

/// Als Handler-Argument nutzbar. Ohne `require_user` davor gibt es 401 statt eines Lecks.
impl<S: Send + Sync> FromRequestParts<S> for CurrentUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, AppError> {
        parts
            .extensions
            .get::<CurrentUser>()
            .cloned()
            .ok_or_else(|| AppError::Unauthorized("Nicht angemeldet.".into()))
    }
}

fn text(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .map(|v| String::from_utf8_lossy(v.as_bytes()).trim().to_string())
        .filter(|v| !v.is_empty())
}

pub(crate) async fn require_user(
    State(kit): State<Kit>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut req: Request,
    next: Next,
) -> AppResult<Response> {
    let (username, display_name) = match kit.config.auth_mode {
        AuthMode::None => (kit.config.default_user.clone(), None),
        AuthMode::Authelia => {
            let ip = peer.ip().to_canonical();
            if !kit.config.trusted_proxies.iter().any(|net| net.contains(&ip)) {
                tracing::warn!(%ip, "request from untrusted address rejected");
                return Err(AppError::Forbidden("Zugriff nur über den Reverse Proxy erlaubt.".into()));
            }
            let user = text(req.headers(), "remote-user")
                .ok_or_else(|| AppError::Unauthorized("Sitzung abgelaufen. Bitte neu anmelden.".into()))?;
            (user, text(req.headers(), "remote-name"))
        }
    };
    let id = user_id(&kit, &username, display_name.as_deref()).await?;
    // Mit dem Namen, weil nach dem Löschen eines Kontos ein anderer Nutzer dieselbe Nummer bekommen kann.
    let owner = format!("{id}-{}", &fingerprint(&username)[..12]);
    req.extensions_mut().insert(CurrentUser { id, username, display_name });
    let mut resp = next.run(req).await;
    // Der Service Worker erkennt daran einen Nutzerwechsel und leert seinen Speicher.
    resp.headers_mut().insert("x-kit-user", HeaderValue::try_from(owner).map_err(anyhow::Error::from)?);
    Ok(resp)
}

async fn user_id(kit: &Kit, username: &str, display_name: Option<&str>) -> AppResult<i64> {
    if let Some(id) = kit.users.read().await.get(username) {
        return Ok(*id);
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO users (username, display_name) VALUES (?, ?)
         ON CONFLICT(username) DO UPDATE SET display_name = COALESCE(excluded.display_name, users.display_name)
         RETURNING id",
    )
    .bind(username)
    .bind(display_name)
    .fetch_one(&kit.db)
    .await?;
    kit.users.write().await.insert(username.to_string(), id);
    Ok(id)
}

/// Schreibende Anfragen nur von der eigenen Seite. Programme ohne Browser-Kopfzeilen dürfen durch.
pub(crate) async fn same_origin(req: Request, next: Next) -> AppResult<Response> {
    if !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        let h = req.headers();
        let site_ok = text(h, "sec-fetch-site").is_none_or(|s| s == "same-origin" || s == "none");
        let host = text(h, header::HOST.as_str());
        let origin_ok = text(h, header::ORIGIN.as_str()).is_none_or(|o| {
            o.split_once("://").map(|(_, rest)| rest.to_string()) == host
        });
        if !site_ok || !origin_ok {
            return Err(AppError::Forbidden("Anfrage von einer fremden Seite abgelehnt.".into()));
        }
    }
    Ok(next.run(req).await)
}
