mod api;
mod assets;
mod auth;
mod books;
mod config;
mod covers;
mod ebook;
mod error;
mod feeds;
mod ingest;
mod koreader;
mod net;
mod opds;
mod providers;
mod public;
mod quotes;
mod reader;
mod shelves;
mod state;
mod stats;
mod transfer;
mod util;

use std::{net::SocketAddr, time::Duration};

use axum::{
    extract::Request,
    http::{header, HeaderValue},
    middleware::{self, Next},
    response::Response,
    Router,
};
use tower_http::{compression::CompressionLayer, trace::TraceLayer};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

use crate::{config::Config, state::AppState};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| "library=info,tower_http=info".into()))
        .with(tracing_subscriber::fmt::layer().compact())
        .init();

    let cfg = Config::from_env()?;
    let bind: SocketAddr = cfg.bind_addr.parse()?;
    let auth_mode = cfg.auth_mode;
    let ingest_interval = cfg.ingest_interval_secs;
    let state = AppState::init(cfg).await?;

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
                            "INSERT INTO users (username) VALUES (?) ON CONFLICT(username) DO UPDATE SET username = excluded.username RETURNING id",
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
        .nest("/koreader", koreader::router())
        .fallback(assets::serve)
        .layer(middleware::from_fn(security_headers))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(bind).await?;
    tracing::info!(%bind, ?auth_mode, ingest_interval, "library server listening");

    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn security_headers(req: Request, next: Next) -> Response {
    let mut resp = next.run(req).await;
    let h = resp.headers_mut();
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("SAMEORIGIN"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("strict-origin-when-cross-origin"));
    h.insert(
        header::HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(self), microphone=(), geolocation=()"),
    );
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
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
