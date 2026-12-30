use std::{collections::HashMap, net::SocketAddr, sync::Arc};

use anyhow::Context;
use axum::{
    extract::State,
    http::{header, HeaderName, HeaderValue, StatusCode},
    middleware,
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use rust_embed::RustEmbed;
use sqlx::{migrate::Migrator, SqlitePool};
use tokio::sync::RwLock;
use tower_http::compression::CompressionLayer;

use crate::{assets, auth, db, limit::Limiter, repeat, secrets::Secrets, AppError, Ext, KitConfig};

/// Gemeinsamer Zustand. Hat die App eigenen Zustand, leitet sie `FromRef` darauf ab.
#[derive(Clone)]
pub struct Kit {
    pub config: Arc<KitConfig>,
    pub db: SqlitePool,
    /// Verschlüsselt, was am Server liegen muss, siehe `secrets.rs`.
    pub secrets: Arc<Secrets>,
    /// Zählt Anfragen ohne Anmeldung, siehe `limit.rs`.
    pub limiter: Arc<Limiter>,
    pub(crate) users: Arc<RwLock<HashMap<String, i64>>>,
}

impl Kit {
    pub async fn init(config: KitConfig, migrator: &Migrator) -> anyhow::Result<Self> {
        let db = db::open(&config, migrator).await?;
        let secrets = Arc::new(Secrets::load(&config.data_dir)?);
        Ok(Self { config: Arc::new(config), db, secrets, limiter: Arc::default(), users: Arc::default() })
    }
}

async fn health(State(kit): State<Kit>) -> impl IntoResponse {
    let ok = sqlx::query_scalar::<_, i64>("SELECT 1").fetch_one(&kit.db).await.is_ok();
    let status = if ok { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE };
    (status, Json(serde_json::json!({ "status": if ok { "ok" } else { "gestört" } })))
}

/// Baut die App: `api` liegt unter `/api` und immer hinter Anmeldung und Herkunftsprüfung.
pub fn app<E: RustEmbed + 'static>(kit: &Kit, api: Router) -> Router {
    app_with_ext::<E>(kit, api, Ext::new(kit.clone()))
}

/// Wie `app`, dazu der Zugang ohne Anmeldung unter `/ext`.
pub fn app_with_ext<E: RustEmbed + 'static>(kit: &Kit, api: Router, ext: Ext) -> Router {
    let protected = api
        .fallback(|| async { AppError::NotFound })
        .layer(middleware::from_fn_with_state(kit.clone(), repeat::once))
        .layer(middleware::from_fn_with_state(kit.clone(), auth::require_user))
        .layer(middleware::from_fn(auth::same_origin));

    let img = kit.config.img_sources.join(" ");
    let csp = format!(
        "default-src 'self'; img-src 'self' data: blob: {img}; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
    );
    let csp = HeaderValue::from_str(&csp).expect("img_sources enthält ungültige Zeichen");
    let headers = [
        (header::CONTENT_SECURITY_POLICY, csp),
        (header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
        (header::REFERRER_POLICY, HeaderValue::from_static("strict-origin-when-cross-origin")),
        (HeaderName::from_static("permissions-policy"), HeaderValue::from_static("camera=(), microphone=(), geolocation=()")),
    ];

    Router::new()
        .route("/health", get(health))
        .with_state(kit.clone())
        .nest("/api", protected)
        .nest("/ext", ext.into_router())
        .fallback(get(assets::serve::<E>))
        .layer(middleware::map_response(move |mut resp: axum::response::Response| {
            let headers = headers.clone();
            async move {
                for (name, value) in headers {
                    resp.headers_mut().entry(name).or_insert(value);
                }
                resp
            }
        }))
        .layer(CompressionLayer::new())
}

pub fn init_logging() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into());
    tracing_subscriber::fmt().with_env_filter(filter).init();
}

pub async fn serve(kit: &Kit, app: Router) -> anyhow::Result<()> {
    let addr = &kit.config.bind_addr;
    let listener = tokio::net::TcpListener::bind(addr).await.with_context(|| format!("Adresse {addr} ist nicht frei"))?;
    tracing::info!(app = kit.config.app, %addr, "listening");
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(shutdown())
        .await?;
    kit.db.close().await;
    Ok(())
}

async fn shutdown() {
    use tokio::signal::unix::{signal, SignalKind};
    let term = async {
        match signal(SignalKind::terminate()) {
            Ok(mut s) => { s.recv().await; }
            Err(_) => std::future::pending().await,
        }
    };
    tokio::select! { _ = term => {}, _ = tokio::signal::ctrl_c() => {} }
}
