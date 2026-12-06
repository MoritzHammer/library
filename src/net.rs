//! Outbound HTTP helpers with a basic SSRF guard: the server fetches cover
//! images from user-supplied URLs, so private network targets are refused
//! unless ALLOW_PRIVATE_URLS is set.

use std::net::IpAddr;

use reqwest::{redirect, Url};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_documentation()
                || (o[0] == 100 && (o[1] & 0xC0) == 64))
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(mapped));
            }
            let s0 = v6.segments()[0];
            !(v6.is_loopback() || v6.is_unspecified() || (s0 & 0xfe00) == 0xfc00 || (s0 & 0xffc0) == 0xfe80)
        }
    }
}

/// Redirects are followed (max 5) but never to literal private IPs or localhost.
pub fn redirect_policy() -> redirect::Policy {
    redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        let allow_private = matches!(
            std::env::var("ALLOW_PRIVATE_URLS").as_deref(),
            Ok("1" | "true" | "yes")
        );
        let url = attempt.url();
        let bad_host = match url.host() {
            Some(url::Host::Ipv4(ip)) => !is_public(IpAddr::V4(ip)),
            Some(url::Host::Ipv6(ip)) => !is_public(IpAddr::V6(ip)),
            Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
            None => true,
        };
        if bad_host && !allow_private {
            attempt.stop()
        } else {
            attempt.follow()
        }
    })
}

pub async fn guard_public_url(state: &AppState, raw: &str) -> AppResult<Url> {
    let url = Url::parse(raw.trim()).map_err(|_| AppError::bad("Ungültige URL."))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::bad("Nur http- und https-Adressen sind erlaubt."));
    }
    let host = url.host_str().ok_or_else(|| AppError::bad("Die URL enthält keinen Host."))?.to_string();
    if state.config.allow_private_urls {
        return Ok(url);
    }
    let port = url.port_or_known_default().unwrap_or(443);
    let host_for_lookup = host.trim_start_matches('[').trim_end_matches(']').to_string();
    let addrs = tokio::net::lookup_host((host_for_lookup.as_str(), port))
        .await
        .map_err(|_| AppError::bad("Der Host der URL konnte nicht aufgelöst werden."))?;
    let mut any = false;
    for addr in addrs {
        any = true;
        if !is_public(addr.ip()) {
            return Err(AppError::bad("Adressen im lokalen Netz sind nicht erlaubt."));
        }
    }
    if !any {
        return Err(AppError::bad("Der Host der URL konnte nicht aufgelöst werden."));
    }
    Ok(url)
}

/// Downloads at most `max` bytes. Returns body and content type.
pub async fn fetch_limited(state: &AppState, url: Url, max: usize) -> AppResult<(Vec<u8>, Option<String>)> {
    let mut resp = state
        .http
        .get(url)
        .header(
            reqwest::header::ACCEPT,
            "image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8",
        )
        .send()
        .await?
        .error_for_status()?;
    if resp.content_length().is_some_and(|len| len as usize > max) {
        return Err(AppError::bad("Die Datei ist zu groß."));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if body.len() + chunk.len() > max {
            return Err(AppError::bad("Die Datei ist zu groß."));
        }
        body.extend_from_slice(&chunk);
    }
    Ok((body, content_type))
}

/// Fetches an image from a public URL and verifies it is a real, non-placeholder image (>= 40x40 px).
pub async fn fetch_image(state: &AppState, raw_url: &str, max: usize) -> AppResult<(Vec<u8>, String)> {
    let url = guard_public_url(state, raw_url).await?;
    let (bytes, _) = fetch_limited(state, url, max).await?;
    let format = image::guess_format(&bytes).map_err(|_| AppError::bad("Die Adresse liefert kein Bild."))?;
    let reader = image::ImageReader::with_format(std::io::Cursor::new(&bytes), format);
    if let Ok((w, h)) = reader.into_dimensions() {
        if w < 40 || h < 40 {
            return Err(AppError::bad("Die Adresse liefert nur ein Platzhalter-Bild."));
        }
    }
    Ok((bytes, format.to_mime_type().to_string()))
}

/// Fetches XML/RSS/Atom text from a public URL with SSRF guard and strict size cap.
pub async fn fetch_text_limited(state: &AppState, raw_url: &str, max: usize) -> AppResult<String> {
    let url = guard_public_url(state, raw_url).await?;
    let mut resp = state
        .http
        .get(url)
        .header(
            reqwest::header::ACCEPT,
            "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.5",
        )
        .send()
        .await?
        .error_for_status()?;
    if resp.content_length().is_some_and(|len| len as usize > max) {
        return Err(AppError::bad("Der Feed ist zu groß."));
    }
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if body.len() + chunk.len() > max {
            return Err(AppError::bad("Der Feed ist zu groß."));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&body).into_owned())
}
