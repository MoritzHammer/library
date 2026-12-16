//! Tests: Admin-Endpunkte weisen Nicht-Admins serverseitig ab (T62).

use reqwest::{Method, StatusCode};
use serde_json::Value;

use crate::test_support::{isolated_app, isolated_app_as};

/// Verwaltungs-Routen, die nur der Admin (`ADMIN_USER`) aufrufen darf.
/// Bewusst ohne JSON-Body, damit der Body-Extraktor nicht vor der Rechteprüfung greift.
const ADMIN_ONLY: &[(&str, &str)] = &[
    ("GET", "/api/admin/drops"),
    ("GET", "/api/admin/drops/zip"),
    ("DELETE", "/api/admin/drops/files"),
    ("POST", "/api/jobs/run"),
    ("POST", "/api/admin/backups/run"),
    ("GET", "/api/admin/backups/backup.sqlite"),
    ("GET", "/api/search/annas/status"),
    ("POST", "/api/inbox/scan"),
];

#[tokio::test]
async fn non_admin_gets_403_on_admin_routes() {
    let app = isolated_app_as("admin_403", "anna").await;
    for (method, path) in ADMIN_ONLY {
        let m = Method::from_bytes(method.as_bytes()).unwrap();
        let res = app.client.request(m, app.url(path)).send().await.unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN, "{method} {path} muss für Nicht-Admins 403 liefern");
    }
}

#[tokio::test]
async fn admin_passes_admin_guard() {
    let app = isolated_app("admin_ok").await;
    let res = app.client.get(app.url("/api/admin/drops")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK, "Admin darf die Ablage-Verwaltung lesen");
    let res = app.client.get(app.url("/api/search/annas/status")).send().await.unwrap();
    assert_eq!(res.status(), StatusCode::OK, "Admin darf den Anna's-Status lesen");
}

#[tokio::test]
async fn job_list_hides_nightly_settings_from_non_admin() {
    let user_app = isolated_app_as("admin_jobs_user", "anna").await;
    let body: Value = user_app.client.get(user_app.url("/api/jobs")).send().await.unwrap().json().await.unwrap();
    assert_eq!(body["is_admin"], Value::Bool(false));
    assert_eq!(body["settings"], Value::Null, "Nachtzeit-Einstellungen nur für Admins");
    assert_eq!(body["backups"].as_array().map(Vec::len).unwrap_or(0), 0);

    let admin_app = isolated_app("admin_jobs_admin").await;
    let body: Value = admin_app.client.get(admin_app.url("/api/jobs")).send().await.unwrap().json().await.unwrap();
    assert_eq!(body["is_admin"], Value::Bool(true));
    assert!(body["settings"].is_object(), "Admin sieht die Nachtzeit-Einstellungen");
}
