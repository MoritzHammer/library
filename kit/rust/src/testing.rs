//! Hilfen für Tests: eigene Datenbank je Test und Anfragen als bestimmter Nutzer.

use std::{net::SocketAddr, sync::atomic::{AtomicU32, Ordering}};

use axum::{body::Body, extract::ConnectInfo, http::{header, Request}, Router};
use serde_json::Value;
use tower::ServiceExt as _;

use crate::{AuthMode, KitConfig};

pub fn config(app: &'static str) -> KitConfig {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!("kit-{app}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&dir);
    KitConfig {
        app,
        bind_addr: String::new(),
        data_dir: dir,
        auth_mode: AuthMode::Authelia,
        trusted_proxies: vec!["127.0.0.1/32".parse().expect("Netz")],
        default_user: "local".into(),
        admin_user: "admin".into(),
        logout_url: None,
        nightly_time: None,
        public_url: None,
        ntfy_url: None,
        lan_services: vec![],
        img_sources: vec![],
        own_users_table: false,
    }
}

pub async fn send(app: &Router, mut req: Request<Body>, peer: &str) -> (u16, Value) {
    let peer: SocketAddr = format!("{peer}:4000").parse().expect("Adresse");
    req.extensions_mut().insert(ConnectInfo(peer));
    let resp = app.clone().oneshot(req).await.expect("Antwort");
    let status = resp.status().as_u16();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.expect("Inhalt");
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

/// Anfrage als angemeldeter Nutzer, wie sie vom Reverse Proxy kommt.
pub async fn call(app: &Router, user: &str, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header("remote-user", user)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |b| Body::from(b.to_string())))
        .expect("Anfrage");
    send(app, req, "127.0.0.1").await
}

/// Anfrage an `/ext` ohne Anmeldung, auf Wunsch mit Schlüssel.
pub async fn call_ext(app: &Router, key: Option<&str>, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let mut req = Request::builder().method(method).uri(path).header(header::CONTENT_TYPE, "application/json");
    if let Some(key) = key {
        req = req.header(header::AUTHORIZATION, format!("Bearer {key}"));
    }
    send(app, req.body(body.map_or_else(Body::empty, |b| Body::from(b.to_string()))).expect("Anfrage"), "203.0.113.9").await
}
