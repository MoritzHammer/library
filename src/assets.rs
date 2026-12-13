//! Embedded static frontend served directly from the Rust binary.

use axum::{
    body::Body,
    http::{header, StatusCode, Uri},
    response::Response,
};
use rust_embed::Embed;

#[derive(Embed)]
#[folder = "web/"]
struct WebAssets;

pub fn index_html_template() -> Option<String> {
    WebAssets::get("index.html").and_then(|file| String::from_utf8(file.data.into_owned()).ok())
}

pub async fn serve(uri: Uri) -> Response {
    let raw = uri.path().trim_start_matches('/');
    let path = if raw.is_empty() { "index.html" } else { raw };

    if let Some(file) = WebAssets::get(path) {
        return response_for(path, file.data.into_owned());
    }
    // SPA fallback for client-side routes, but never swallow missing asset paths.
    if !path.contains('.') {
        if let Some(index) = WebAssets::get("index.html") {
            return response_for("index.html", index.data.into_owned());
        }
    }
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from("Not Found"))
        .unwrap()
}

fn response_for(path: &str, bytes: Vec<u8>) -> Response {
    let mime = if path.ends_with(".webmanifest") {
        "application/manifest+json; charset=utf-8".to_string()
    } else if path == "sw.js" {
        "application/javascript; charset=utf-8".to_string()
    } else {
        mime_guess::from_path(path).first_or_octet_stream().to_string()
    };
    let cache = if path.starts_with("fonts/")
        || path.starts_with("icons/")
        || path.ends_with(".woff2")
        || path.ends_with(".svg")
    {
        "public, max-age=31536000, immutable"
    } else if path.ends_with(".html") || path.ends_with(".webmanifest") || path == "sw.js" {
        "no-cache"
    } else {
        "public, max-age=300"
    };
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache);
    if path == "sw.js" {
        builder = builder.header("Service-Worker-Allowed", "/");
    }
    builder.body(Body::from(bytes)).unwrap()
}
