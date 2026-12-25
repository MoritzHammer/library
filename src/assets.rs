//! Embedded static frontend served directly from the Rust binary.

use axum::{
    body::Body,
    http::{header, HeaderMap, StatusCode, Uri},
    response::Response,
};
use rust_embed::{Embed, EmbeddedFile};

#[derive(Embed)]
#[folder = "web/"]
struct WebAssets;

pub fn index_html_template() -> Option<String> {
    WebAssets::get("index.html").and_then(|file| String::from_utf8(file.data.into_owned()).ok())
}

pub async fn serve(uri: Uri, headers: HeaderMap) -> Response {
    let if_none_match = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok());
    let raw = uri.path().trim_start_matches('/');
    let path = if raw.is_empty() { "index.html" } else { raw };

    if let Some(file) = WebAssets::get(path) {
        return response_for(path, file, if_none_match);
    }
    // SPA fallback for client-side routes, but never swallow missing asset paths.
    if !path.contains('.') {
        if let Some(index) = WebAssets::get("index.html") {
            return response_for("index.html", index, if_none_match);
        }
    }
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from("Not Found"))
        .unwrap()
}

/// Prüfsumme des Inhalts als ETag, damit der Browser unveränderte Dateien nicht neu lädt.
fn etag_of(file: &EmbeddedFile) -> String {
    let hash = file.metadata.sha256_hash();
    let hex: String = hash[..16].iter().map(|b| format!("{b:02x}")).collect();
    format!("\"{hex}\"")
}

/// `If-None-Match` kann mehrere Werte und das Präfix `W/` (z. B. nach Komprimierung im Proxy) enthalten.
fn etag_matches(if_none_match: Option<&str>, etag: &str) -> bool {
    if_none_match.is_some_and(|value| {
        value
            .split(',')
            .map(|v| v.trim().trim_start_matches("W/"))
            .any(|v| v == "*" || v == etag)
    })
}

fn response_for(path: &str, file: EmbeddedFile, if_none_match: Option<&str>) -> Response {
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
    } else {
        // Seite, Skripte und Styles gehören zusammen. Der Browser fragt deshalb immer nach, sonst
        // laufen nach einem Update alte und neue Module gemischt.
        "no-cache"
    };
    let etag = etag_of(&file);
    if etag_matches(if_none_match, &etag) {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::CACHE_CONTROL, cache)
            .header(header::ETAG, etag)
            .body(Body::empty())
            .unwrap();
    }
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache)
        .header(header::ETAG, etag);
    if path == "sw.js" {
        builder = builder.header("Service-Worker-Allowed", "/");
    }
    builder.body(Body::from(file.data.into_owned())).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn get(path: &str, etag: Option<&str>) -> Response {
        let mut headers = HeaderMap::new();
        if let Some(etag) = etag {
            headers.insert(header::IF_NONE_MATCH, etag.parse().unwrap());
        }
        serve(path.parse().unwrap(), headers).await
    }

    #[tokio::test]
    async fn skripte_und_styles_werden_immer_geprueft() {
        for path in ["/js/app.js", "/js/settings-pages.js", "/css/app.css", "/kit/css/tokens.css", "/app"] {
            let resp = get(path, None).await;
            assert_eq!(resp.status(), StatusCode::OK, "{path}");
            assert_eq!(resp.headers()[header::CACHE_CONTROL], "no-cache", "{path}");
            assert!(resp.headers().contains_key(header::ETAG), "{path}");
        }
    }

    #[tokio::test]
    async fn unveraenderte_datei_liefert_304() {
        let first = get("/js/app.js", None).await;
        let etag = first.headers()[header::ETAG].to_str().unwrap().to_string();
        for value in [etag.clone(), format!("W/{etag}"), format!("\"alt\", {etag}")] {
            let resp = get("/js/app.js", Some(&value)).await;
            assert_eq!(resp.status(), StatusCode::NOT_MODIFIED, "{value}");
        }
        let changed = get("/js/app.js", Some("\"alt\"")).await;
        assert_eq!(changed.status(), StatusCode::OK);
    }
}
