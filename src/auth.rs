use std::net::SocketAddr;

use axum::{
    extract::{ConnectInfo, Request, State},
    http::HeaderMap,
    middleware::Next,
    response::Response,
};

use crate::{
    config::AuthMode,
    error::{AppError, AppResult},
    state::AppState,
};

/// The authenticated user, inserted into request extensions by [`require_user`].
#[derive(Debug, Clone)]
pub struct CurrentUser {
    pub id: i64,
    pub username: String,
    pub display_name: Option<String>,
}

fn header_value(headers: &HeaderMap, name: &axum::http::HeaderName) -> Option<String> {
    headers
        .get(name)
        .map(|v| String::from_utf8_lossy(v.as_bytes()).trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Resolves the user for every API request.
///
/// In `authelia` mode the reverse proxy (Traefik / Nginx / Caddy with Authelia
/// forward auth) sets `Remote-User`, `Remote-Name` and `Remote-Email`. The
/// container must only be reachable through that proxy, otherwise the headers
/// could be forged. `TRUSTED_PROXIES` enforces this at the application level.
pub async fn require_user(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut req: Request,
    next: Next,
) -> AppResult<Response> {
    let cfg = &state.config;
    if matches!(cfg.auth_mode, AuthMode::Authelia) && !cfg.trusted_proxies.is_empty() {
        let ip = peer.ip().to_canonical();
        if !cfg.trusted_proxies.iter().any(|net| net.contains(&ip)) {
            tracing::warn!(%ip, "request from untrusted address rejected");
            return Err(AppError::Forbidden("Zugriff nur über den Reverse Proxy erlaubt.".into()));
        }
    }

    let (username, display_name, email) = match cfg.auth_mode {
        AuthMode::None => (cfg.default_user.clone(), None, None),
        AuthMode::Authelia => {
            let headers = req.headers();
            let user = header_value(headers, &cfg.header_user).ok_or_else(|| {
                AppError::Unauthorized(format!(
                    "Kein Benutzer-Header ({}) gefunden. Läuft die Anfrage über Authelia?",
                    cfg.header_user
                ))
            })?;
            (user, header_value(headers, &cfg.header_name), header_value(headers, &cfg.header_email))
        }
    };

    let id = user_id(&state, &username, display_name.as_deref(), email.as_deref()).await?;
    req.extensions_mut().insert(CurrentUser { id, username, display_name });
    Ok(next.run(req).await)
}

async fn user_id(state: &AppState, username: &str, display_name: Option<&str>, email: Option<&str>) -> AppResult<i64> {
    if let Some(id) = state.user_cache.read().await.get(username) {
        return Ok(*id);
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO users (username, display_name, email) VALUES (?, ?, ?)
         ON CONFLICT(username) DO UPDATE SET
            display_name = COALESCE(excluded.display_name, users.display_name),
            email = COALESCE(excluded.email, users.email)
         RETURNING id",
    )
    .bind(username)
    .bind(display_name)
    .bind(email)
    .fetch_one(&state.db)
    .await?;
    let _ = crate::shelves::ensure_default_wishlist(&state.db, id).await;
    state.user_cache.write().await.insert(username.to_string(), id);
    Ok(id)
}
