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

pub fn require_admin(state: &AppState, user: &CurrentUser, msg: &str) -> AppResult<()> {
    if !state.config.is_admin(&user.username) {
        return Err(AppError::Forbidden(msg.to_string()));
    }
    Ok(())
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
    if matches!(cfg.auth_mode, AuthMode::Authelia) {
        if cfg.trusted_proxies.is_empty() {
            tracing::error!("AUTH_MODE=authelia without TRUSTED_PROXIES; rejecting request");
            return Err(AppError::Forbidden(
                "Keine vertrauenswürdigen Proxys konfiguriert (TRUSTED_PROXIES).".into(),
            ));
        }
        let ip = peer.ip().to_canonical();
        if !cfg.trusted_proxies.iter().any(|net| net.contains(&ip)) {
            tracing::warn!(%ip, "request from untrusted address rejected");
            return Err(AppError::Forbidden("Zugriff nur über den Reverse Proxy erlaubt.".into()));
        }
    }

    let (username, display_name, email) = match cfg.auth_mode {
        AuthMode::None => (cfg.default_user.clone(), None, None),
        AuthMode::Demo => {
            let visitor = crate::demo::identify(&req, peer.ip(), &cfg.trusted_proxies);
            let (user, cookie) = crate::demo::session(&state, visitor).await?;
            let id = user_id(&state, &user, Some("Demo"), None).await?;
            req.extensions_mut().insert(CurrentUser { id, username: user, display_name: Some("Demo".into()) });
            let mut resp = next.run(req).await;
            if let Some(c) = cookie {
                resp.headers_mut().append(axum::http::header::SET_COOKIE, c);
            }
            return Ok(resp);
        }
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
    // Neue Nutzer sind privat: Profil, Wunschliste und Vorschläge schaltet jeder selbst frei.
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO users (username, display_name, email, public_profile, public_wishlist, accept_suggestions)
         VALUES (?, ?, ?, 0, 0, 0)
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        extract::Extension,
        http::{HeaderName, HeaderValue},
        middleware,
        routing::get,
        serve::ListenerExt as _,
        Json, Router,
    };
    use ipnet::IpNet;
    use serde_json::{json, Value};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    struct OneShotListener {
        stream: Option<tokio::io::DuplexStream>,
        peer: SocketAddr,
    }

    impl axum::serve::Listener for OneShotListener {
        type Io = tokio::io::DuplexStream;
        type Addr = SocketAddr;

        async fn accept(&mut self) -> (Self::Io, Self::Addr) {
            match self.stream.take() {
                Some(io) => (io, self.peer),
                None => std::future::pending().await,
            }
        }

        fn local_addr(&self) -> std::io::Result<Self::Addr> {
            Ok(self.peer)
        }
    }

    #[tokio::test]
    async fn new_users_start_private_and_existing_settings_stay() {
        let (state, _) = crate::test_support::test_state("auth_private").await;
        let flags = |id: i64| {
            let db = state.db.clone();
            async move {
                sqlx::query_as::<_, (i64, i64, i64, i64)>(
                    "SELECT public_profile, public_wishlist, accept_suggestions, public_reading FROM users WHERE id = ?",
                )
                .bind(id)
                .fetch_one(&db)
                .await
                .unwrap()
            }
        };
        let id = super::user_id(&state, "neu", Some("Neu"), None).await.unwrap();
        assert_eq!(flags(id).await, (0, 0, 0, 0));

        sqlx::query("UPDATE users SET public_profile = 1 WHERE id = ?").bind(id).execute(&state.db).await.unwrap();
        state.user_cache.write().await.clear();
        assert_eq!(super::user_id(&state, "neu", Some("Neuer Name"), None).await.unwrap(), id);
        assert_eq!(flags(id).await, (1, 0, 0, 0));
    }

    async fn authelia_state(tag: &str, proxies: &[&str]) -> AppState {
        let (mut state, _) = crate::test_support::test_state(tag).await;
        let mut cfg = (*state.config).clone();
        cfg.auth_mode = AuthMode::Authelia;
        cfg.trusted_proxies = proxies
            .iter()
            .map(|s| s.parse::<IpNet>().unwrap())
            .collect();
        state.config = Arc::new(cfg);
        state
    }

    async fn send_request(
        state: AppState,
        peer: SocketAddr,
        headers: &[(&str, &str)],
    ) -> (u16, Value) {
        async fn ok_handler(Extension(user): Extension<CurrentUser>) -> Json<Value> {
            Json(json!({
                "id": user.id,
                "username": user.username,
                "display_name": user.display_name,
            }))
        }

        let app = Router::new()
            .route("/", get(ok_handler))
            .route_layer(middleware::from_fn_with_state(state, require_user));

        let (mut client, server) = tokio::io::duplex(16 * 1024);
        let listener = OneShotListener {
            stream: Some(server),
            peer,
        }
        .tap_io(|_| {});

        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let server_task = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await;
        });

        let mut raw_req =
            String::from("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n");
        for (name, val) in headers {
            raw_req.push_str(name);
            raw_req.push_str(": ");
            raw_req.push_str(val);
            raw_req.push_str("\r\n");
        }
        raw_req.push_str("\r\n");

        client.write_all(raw_req.as_bytes()).await.unwrap();
        client.flush().await.unwrap();

        let mut raw_resp = String::new();
        client.read_to_string(&mut raw_resp).await.unwrap();

        let _ = shutdown_tx.send(());
        let _ = server_task.await;

        let (head, body) = raw_resp
            .split_once("\r\n\r\n")
            .expect("HTTP response should contain header/body separator");
        let status_line = head.lines().next().expect("HTTP status line");
        let status: u16 = status_line
            .split_whitespace()
            .nth(1)
            .expect("HTTP status code")
            .parse()
            .expect("numeric HTTP status code");
        let json: Value = serde_json::from_str(body).expect("JSON response body");
        (status, json)
    }

    #[tokio::test]
    async fn trusted_proxy_allows_authelia_user_and_creates_db_row_and_wishlist() {
        let state = authelia_state("auth_trusted", &["127.0.0.1/32", "10.0.0.0/8"]).await;

        let (status, body) = send_request(
            state.clone(),
            "127.0.0.1:40000".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status, 200);
        assert_eq!(body["username"], "alice");

        let db_uid: i64 = sqlx::query_scalar("SELECT id FROM users WHERE username = 'alice'")
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert_eq!(body["id"].as_i64(), Some(db_uid));

        let wishlist_name: String = sqlx::query_scalar(
            "SELECT name FROM shelves WHERE user_id = ? AND is_default = 1",
        )
        .bind(db_uid)
        .fetch_one(&state.db)
        .await
        .unwrap();
        assert_eq!(wishlist_name, crate::shelves::DEFAULT_WISHLIST_NAME);

        let (status_cidr, body_cidr) = send_request(
            state,
            "10.0.0.5:40000".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status_cidr, 200);
        assert_eq!(body_cidr["username"], "alice");
    }

    #[tokio::test]
    async fn untrusted_peer_with_valid_remote_user_returns_forbidden() {
        let state = authelia_state("auth_untrusted_valid", &["127.0.0.1/32"]).await;

        let (status, _) = send_request(
            state.clone(),
            "203.0.113.10:5555".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status, 403);

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE username = 'alice'")
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn untrusted_peer_without_remote_user_returns_forbidden_not_unauthorized() {
        let state = authelia_state("auth_untrusted_missing", &["127.0.0.1/32"]).await;

        let (status, _) =
            send_request(state, "203.0.113.10:5555".parse().unwrap(), &[]).await;
        assert_eq!(status, 403);
    }

    #[tokio::test]
    async fn untrusted_peer_with_spoofed_forwarded_for_still_returns_forbidden() {
        let state = authelia_state("auth_spoofed_xff", &["127.0.0.1/32"]).await;

        let (status, _) = send_request(
            state,
            "203.0.113.10:5555".parse().unwrap(),
            &[
                ("X-Forwarded-For", "127.0.0.1"),
                ("X-Real-IP", "127.0.0.1"),
                ("Remote-User", "alice"),
            ],
        )
        .await;
        assert_eq!(status, 403);
    }

    #[tokio::test]
    async fn ipv4_mapped_ipv6_peer_is_canonicalized_against_ipv4_cidr() {
        let state = authelia_state("auth_v4_mapped", &["127.0.0.1/32"]).await;

        let (status, body) = send_request(
            state.clone(),
            "[::ffff:127.0.0.1]:1234".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status, 200);
        assert_eq!(body["username"], "alice");

        let (status_untrusted, _) = send_request(
            state,
            "[::ffff:203.0.113.10]:1234".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status_untrusted, 403);
    }

    #[tokio::test]
    async fn native_ipv6_peer_checked_against_ipv4_and_ipv6_cidrs() {
        let state_v4 = authelia_state("auth_v6_vs_v4", &["0.0.0.0/0"]).await;
        let (status_v4, _) = send_request(
            state_v4,
            "[::1]:1234".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status_v4, 403);

        let state_v6 = authelia_state("auth_v6_vs_v6", &["::1/128"]).await;
        let (status_v6, body_v6) = send_request(
            state_v6,
            "[::1]:1234".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status_v6, 200);
        assert_eq!(body_v6["username"], "alice");
    }

    #[tokio::test]
    async fn empty_trusted_proxies_is_rejected_in_authelia_mode() {
        let state = authelia_state("auth_empty_proxies", &[]).await;

        let (status_with_header, _) = send_request(
            state.clone(),
            "203.0.113.10:5555".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status_with_header, 403);

        let (status_without_header, _) =
            send_request(state.clone(), "203.0.113.10:5555".parse().unwrap(), &[]).await;
        assert_eq!(status_without_header, 403);

        let (status_loopback, _) = send_request(
            state,
            "127.0.0.1:40000".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status_loopback, 403);
    }

    #[tokio::test]
    async fn broad_ipv4_cidr_allows_arbitrary_ipv4_peer() {
        let state = authelia_state("auth_broad_cidr", &["0.0.0.0/0"]).await;

        let (status, body) = send_request(
            state,
            "203.0.113.10:5555".parse().unwrap(),
            &[("Remote-User", "alice")],
        )
        .await;
        assert_eq!(status, 200);
        assert_eq!(body["username"], "alice");
    }

    #[tokio::test]
    async fn missing_empty_or_whitespace_remote_user_returns_unauthorized() {
        let state = authelia_state("auth_missing_user", &["127.0.0.1/32"]).await;
        let peer: SocketAddr = "127.0.0.1:40000".parse().unwrap();

        let (status_missing, _) = send_request(state.clone(), peer, &[]).await;
        assert_eq!(status_missing, 401);

        let (status_empty, _) =
            send_request(state.clone(), peer, &[("Remote-User", "")]).await;
        assert_eq!(status_empty, 401);

        let (status_ws, _) = send_request(state, peer, &[("Remote-User", "   ")]).await;
        assert_eq!(status_ws, 401);

        let name = HeaderName::from_static("remote-user");
        let mut headers = HeaderMap::new();
        assert_eq!(header_value(&headers, &name), None);
        headers.insert(name.clone(), HeaderValue::from_static(""));
        assert_eq!(header_value(&headers, &name), None);
        headers.insert(name.clone(), HeaderValue::from_static("   "));
        assert_eq!(header_value(&headers, &name), None);
    }

    #[tokio::test]
    async fn headers_are_trimmed_and_custom_header_user_is_respected() {
        let state = authelia_state("auth_trimmed", &["127.0.0.1/32"]).await;
        let peer: SocketAddr = "127.0.0.1:40000".parse().unwrap();

        let (status, body) = send_request(
            state.clone(),
            peer,
            &[
                ("Remote-User", "  bob  "),
                ("Remote-Name", "  Bob Builder  "),
                ("Remote-Email", "  bob@example.com  "),
            ],
        )
        .await;
        assert_eq!(status, 200);
        assert_eq!(body["username"], "bob");
        assert_eq!(body["display_name"], "Bob Builder");

        let row: (Option<String>, Option<String>) =
            sqlx::query_as("SELECT display_name, email FROM users WHERE username = 'bob'")
                .fetch_one(&state.db)
                .await
                .unwrap();
        assert_eq!(row.0.as_deref(), Some("Bob Builder"));
        assert_eq!(row.1.as_deref(), Some("bob@example.com"));

        let h_user = HeaderName::from_static("remote-user");
        let mut hmap = HeaderMap::new();
        hmap.insert(h_user.clone(), HeaderValue::from_static("  bob  "));
        assert_eq!(header_value(&hmap, &h_user).as_deref(), Some("bob"));

        let mut custom_state = authelia_state("auth_custom_header", &["127.0.0.1/32"]).await;
        let mut cfg = (*custom_state.config).clone();
        cfg.header_user = HeaderName::from_static("x-auth-user");
        custom_state.config = Arc::new(cfg);

        let (status_default_ignored, _) =
            send_request(custom_state.clone(), peer, &[("Remote-User", "alice")]).await;
        assert_eq!(status_default_ignored, 401);

        let (status_custom, body_custom) =
            send_request(custom_state, peer, &[("X-Auth-User", "carol")]).await;
        assert_eq!(status_custom, 200);
        assert_eq!(body_custom["username"], "carol");
    }

    #[tokio::test]
    async fn auth_mode_none_ignores_headers_and_trusted_proxies() {
        let (mut state, _) = crate::test_support::test_state("auth_mode_none").await;
        let mut cfg = (*state.config).clone();
        cfg.auth_mode = AuthMode::None;
        cfg.default_user = "moritz".into();
        cfg.trusted_proxies = vec!["127.0.0.1/32".parse().unwrap()];
        state.config = Arc::new(cfg);

        let untrusted_peer: SocketAddr = "203.0.113.10:5555".parse().unwrap();

        let (status_header, body_header) = send_request(
            state.clone(),
            untrusted_peer,
            &[("Remote-User", "attacker")],
        )
        .await;
        assert_eq!(status_header, 200);
        assert_eq!(body_header["username"], "moritz");

        let (status_no_header, body_no_header) =
            send_request(state, untrusted_peer, &[]).await;
        assert_eq!(status_no_header, 200);
        assert_eq!(body_no_header["username"], "moritz");
    }
}

