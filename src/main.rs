mod activity;
mod api;
mod assets;
mod audit;
mod auth;
mod backup_verify;
mod file_writeback;
mod fulltext;
mod goal_books;
mod booklists;
mod books;
mod circle;
mod config;
mod cover_tones;
mod covers;
mod demo;
mod diary;
mod discover;
mod ebook;
mod error;
mod ingest;
mod jobs;
mod koreader;
mod koreader_plugin;
mod manage;
mod net;
mod notify;
mod onboarding;
mod opds;
mod providers;
mod quick;
mod public;
mod public_drops;
mod quality;
mod quotes;
mod reader;
mod qr;
mod reading_timer;
mod shares;
mod shelf_gifts;
mod shelf_shares;
mod shelves;
mod speech;
mod state;
mod stats;
mod surprise;
mod tags;
mod tierlist;
mod top_ten;
mod transfer;
mod trash;
mod util;
mod visibility;
mod widgets;
mod works;
#[cfg(test)]
mod test_support;

use std::{io::IsTerminal, net::SocketAddr, time::{Duration, Instant}};

use axum::{
    extract::{Request, State},
    http::{header, HeaderValue},
    middleware::{self, Next},
    response::Response,
    Router,
};
use tower_http::compression::CompressionLayer;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

use crate::{config::Config, state::AppState};

/// Frist für offene Verbindungen beim Beenden (Docker wartet insgesamt 10 s).
const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let env_filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| "library=info,tower_http=warn,sqlx=warn".into());
    tracing_subscriber::registry()
        .with(env_filter)
        .with(
            tracing_subscriber::fmt::layer()
                .compact()
                .with_ansi(std::io::stdout().is_terminal())
                .with_target(true),
        )
        .init();

    // Wartungsbefehl: Wiederherstellung prüfen, ohne den Server zu starten (T06).
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("verify-restore") {
        let Some(dir) = args.get(2) else {
            anyhow::bail!("Aufruf: library verify-restore <DATA_DIR>");
        };
        let report = backup_verify::verify_restore(std::path::Path::new(dir)).await?;
        println!("{}", report.render());
        if !report.is_ok() {
            std::process::exit(2);
        }
        return Ok(());
    }

    widgets::init_frame_ancestors(std::env::var("WIDGET_FRAME_ANCESTORS").ok().as_deref())?;
    let cfg = Config::from_env()?;
    let bind: SocketAddr = cfg.bind_addr.parse()?;
    let auth_mode = cfg.auth_mode;
    let ingest_interval = cfg.ingest_interval_secs;
    let data_dir = cfg.data_dir.display().to_string();
    let max_upload_mb = cfg.max_upload_bytes / (1024 * 1024);
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        %bind,
        ?auth_mode,
        %data_dir,
        max_upload_mb,
        ingest_interval,
        "starting library server"
    );
    let state = AppState::init(cfg).await?;
    file_writeback::reconcile_pending(&state).await;
    if auth_mode == config::AuthMode::Demo {
        tracing::warn!("AUTH_MODE=demo: öffentliche Demo mit Beispieldaten, Hintergrunddienste und Zugänge nach außen sind aus");
        demo::spawn_cleanup(state.clone());
    } else {
        jobs::spawn_scheduler(state.clone());
        fulltext::spawn_worker(state.clone());
    }

    // Optional BookDrop / Bindery watch-folder background task.
    if ingest_interval > 0 {
        let bg_state = state.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(ingest_interval.max(5)));
            loop {
                interval.tick().await;
                let default_uid: Option<i64> = sqlx::query_scalar(
                    "SELECT id FROM users ORDER BY id ASC LIMIT 1",
                )
                .fetch_optional(&bg_state.db)
                .await
                .ok()
                .flatten();
                let uid = match default_uid {
                    Some(id) => id,
                    None => {
                        let Ok(id) = sqlx::query_scalar::<_, i64>(
                            "INSERT INTO users (username, public_profile, public_wishlist, accept_suggestions) VALUES (?, 0, 0, 0) ON CONFLICT(username) DO UPDATE SET username = excluded.username RETURNING id",
                        )
                        .bind(&bg_state.config.default_user)
                        .fetch_one(&bg_state.db)
                        .await else {
                            continue;
                        };
                        id
                    }
                };
                match ingest::scan_inbox(&bg_state, uid).await {
                    Ok(rep) if rep.scanned > 0 => {
                        tracing::info!(
                            scanned = rep.scanned,
                            imported = rep.imported,
                            duplicates = rep.duplicates,
                            "inbox auto-ingest completed"
                        );
                    }
                    Err(err) => tracing::warn!(error = %err, "inbox auto-ingest failed"),
                    _ => {}
                }
            }
        });
    }

    let app = Router::new()
        .nest("/api", api::router(state.clone()))
        .nest("/opds", opds::router())
        .nest("/koreader", koreader::router(state.config.max_upload_bytes))
        .route("/u/{username}/book/{book_id}", axum::routing::get(public::serve_public_book_page))
        .route("/widget/{art}", axum::routing::get(widgets::widget_page))
        .route("/widget/bild/{book_id}", axum::routing::get(widgets::widget_cover))
        .route("/s/{token}", axum::routing::get(shares::serve_share_page))
        .route("/s/{token}/cover", axum::routing::get(shares::share_cover))
        .route("/s/{token}/download", axum::routing::get(shares::share_download))
        .route("/s/{token}/qr.svg", axum::routing::get(shares::share_qr_svg))
        .route("/s/r/{token}", axum::routing::get(shelf_shares::page_handler))
        .route("/s/r/{token}/daten", axum::routing::get(shelf_shares::data_handler))
        .route("/s/r/{token}/einbetten", axum::routing::get(shelf_shares::embed_handler))
        .route("/s/r/{token}/geschenke", axum::routing::get(shelf_gifts::list_handler).post(shelf_gifts::reserve_handler).delete(shelf_gifts::undo_handler))
        .route("/s/r/{token}/vorschlag", axum::routing::post(shelf_shares::tip_handler))
        .route("/s/r/{token}/cover/{book}", axum::routing::get(shelf_shares::cover_handler))
        .route("/s/r/{token}/qr.svg", axum::routing::get(shelf_shares::qr_handler))
        .route("/s/q/{token}", axum::routing::get(shares::serve_quote_page))
        .route("/s/q/{token}/buch", axum::routing::get(shares::serve_quote_book_page))
        .route("/s/q/{token}/cover", axum::routing::get(shares::quote_cover))
        .route("/s/q/{token}/qr.svg", axum::routing::get(shares::quote_qr_svg))
        .fallback(assets::serve)
        .layer(middleware::from_fn_with_state(state.clone(), demo::guard))
        .layer(middleware::from_fn(security_headers))
        .layer(CompressionLayer::new())
        .layer(middleware::from_fn_with_state(state.clone(), request_logger))
        .with_state(state.clone());

    let listener = tokio::net::TcpListener::bind(bind).await?;
    tracing::info!(%bind, "library server listening and ready");

    // Laufende Anfragen bekommen kurz Zeit. Live-Verbindungen (Lesekreis) enden nie von selbst und
    // hielten das Beenden sonst auf, bis Docker den Prozess nach 10 s hart abbricht.
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let server = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            let _ = stop_tx.send(());
        });
    tokio::select! {
        res = async { server.await } => res?,
        _ = async {
            let _ = stop_rx.await;
            tokio::time::sleep(SHUTDOWN_GRACE).await;
        } => tracing::info!("open connections closed after grace period"),
    }
    let _ = tokio::time::timeout(Duration::from_secs(2), state.db.close()).await;
    Ok(())
}

/// Logs HTTP traffic cleanly to stdout for `docker logs`, skipping noisy static asset 200s.
async fn request_logger(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let user = req
        .headers()
        .get(&state.config.header_user)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("-")
        .to_string();
    let start = Instant::now();
    let resp = next.run(req).await;
    let status = resp.status().as_u16();
    let latency_ms = start.elapsed().as_millis() as u64;

    let is_static = path.starts_with("/css/")
        || path.starts_with("/js/")
        || path.starts_with("/kit/")
        || path.starts_with("/icons/")
        || path == "/favicon.svg"
        || path == "/manifest.webmanifest"
        || path == "/sw.js";
    let is_health = path == "/api/health" || path == "/healthz";

    if status >= 500 {
        tracing::error!(target: "library::http", %method, %path, status, latency_ms, %user, "request failed");
    } else if status >= 400 {
        tracing::warn!(target: "library::http", %method, %path, status, latency_ms, %user, "client/upstream error");
    } else if is_static || is_health {
        tracing::debug!(target: "library::http", %method, %path, status, latency_ms, %user, "ok");
    } else {
        tracing::info!(target: "library::http", %method, %path, status, latency_ms, %user, "ok");
    }
    resp
}

async fn security_headers(req: Request, next: Next) -> Response {
    let widget_path = widgets::is_widget_path(req.uri().path());
    let shelf_path = req.uri().path().starts_with("/s/r/");
    let mut resp = next.run(req).await;
    let h = resp.headers_mut();
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("SAMEORIGIN"));
    // Vorhandene Werte (z. B. no-referrer auf Teilen-Seiten) bleiben erhalten.
    h.entry(header::REFERRER_POLICY)
        .or_insert(HeaderValue::from_static("strict-origin-when-cross-origin"));
    if widget_path {
        // Nur Widget-Pfade dürfen eingebettet werden (WIDGET_FRAME_ANCESTORS).
        h.remove(header::X_FRAME_OPTIONS);
        h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
        if let Ok(v) = HeaderValue::from_str(&widgets::widget_csp()) {
            h.insert(header::CONTENT_SECURITY_POLICY, v);
            return resp;
        }
    }
    h.insert(
        header::HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(self), microphone=(), geolocation=()"),
    );
    if shelf_path && h.contains_key(header::CONTENT_SECURITY_POLICY) {
        // Geteilte Regale bringen ihre Regeln aus dem Kit mit, samt der Frage, wer sie einbetten darf (frame-ancestors).
        h.remove(header::X_FRAME_OPTIONS);
        return resp;
    }
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'self'; object-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
        ),
    );
    resp
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("shutting down gracefully");
}
