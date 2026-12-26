//! Outbound HTTP helpers with a basic SSRF guard: the server fetches cover
//! images from user-supplied URLs, so private network targets are refused
//! unless ALLOW_PRIVATE_URLS is set.

use std::net::{IpAddr, SocketAddr};

use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    redirect, Url,
};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

/// Resolves the real client IP for rate limiting.
///
/// Only trusts forwarded headers when the TCP peer is in `trusted_proxies`
/// (or when `trusted_proxies` is empty in local/single-user mode).
/// Parses `X-Forwarded-For` from right to left and skips any IP contained in
/// `trusted_proxies` so client-spoofed leftmost entries cannot bypass rate limits.
pub fn trusts_forwarded_headers(state: &AppState, peer: SocketAddr) -> bool {
    let peer_ip = peer.ip().to_canonical();
    state.config.trusted_proxies.is_empty()
        || state.config.trusted_proxies.iter().any(|net| net.contains(&peer_ip))
}

pub fn client_ip(state: &AppState, headers: &axum::http::HeaderMap, peer: SocketAddr) -> String {
    let peer_ip = peer.ip().to_canonical();
    let is_trusted = |ip: IpAddr| state.config.trusted_proxies.iter().any(|net| net.contains(&ip));
    let trust_forwarded = trusts_forwarded_headers(state, peer);
    if trust_forwarded {
        if let Some(raw) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
            for part in raw.rsplit(',') {
                let trimmed = part.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(ip) = trimmed.parse::<IpAddr>() {
                    let canonical = ip.to_canonical();
                    if !is_trusted(canonical) {
                        return canonical.to_string();
                    }
                }
            }
        }
        if let Some(raw) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
            let trimmed = raw.trim();
            if let Ok(ip) = trimmed.parse::<IpAddr>() {
                let canonical = ip.to_canonical();
                if !is_trusted(canonical) {
                    return canonical.to_string();
                }
            }
        }
    }
    peer_ip.to_string()
}

pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            let is_non_public = o[0] == 0 // 0.0.0.0/8 (this network / unspecified)
                || o[0] == 10 // 10.0.0.0/8 (private)
                || (o[0] == 100 && (o[1] & 0xC0) == 64) // 100.64.0.0/10 (CGNAT)
                || o[0] == 127 // 127.0.0.0/8 (loopback)
                || (o[0] == 169 && o[1] == 254) // 169.254.0.0/16 (link-local)
                || (o[0] == 172 && (o[1] & 0xF0) == 16) // 172.16.0.0/12 (private)
                || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0.0/24 (IETF protocol assignments)
                || (o[0] == 192 && o[1] == 0 && o[2] == 2) // 192.0.2.0/24 (TEST-NET-1)
                || (o[0] == 192 && o[1] == 168) // 192.168.0.0/16 (private)
                || (o[0] == 198 && (o[1] & 0xFE) == 18) // 198.18.0.0/15 (benchmarking)
                || (o[0] == 198 && o[1] == 51 && o[2] == 100) // 198.51.100.0/24 (TEST-NET-2)
                || (o[0] == 203 && o[1] == 0 && o[2] == 113) // 203.0.113.0/24 (TEST-NET-3)
                || (o[0] & 0xF0) == 224 // 224.0.0.0/4 (multicast)
                || (o[0] & 0xF0) == 240; // 240.0.0.0/4 (reserved & broadcast)
            !is_non_public
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(mapped));
            }
            let s = v6.segments();
            let is_non_public = v6.is_unspecified() // ::
                || v6.is_loopback() // ::1
                || (s[0] & 0xfe00) == 0xfc00 // fc00::/7 (ULA)
                || (s[0] & 0xffc0) == 0xfe80 // fe80::/10 (link-local)
                || (s[0] & 0xffc0) == 0xfec0 // fec0::/10 (site-local)
                || (s[0] & 0xff00) == 0xff00 // ff00::/8 (multicast)
                || (s[0] == 0x2001 && s[1] == 0x0db8) // 2001:db8::/32 (documentation)
                || (s[0] == 0x0064 && s[1] == 0xff9b && s[2] == 0 && s[3] == 0 && s[4] == 0 && s[5] == 0) // 64:ff9b::/96 (NAT64)
                || (s[0] == 0x0064 && s[1] == 0xff9b && s[2] == 0x0001) // 64:ff9b:1::/48 (NAT64 local-use)
                || s[0] == 0x2002 // 2002::/16 (6to4)
                || (s[0] == 0x2001 && s[1] == 0x0000) // 2001::/32 (Teredo)
                || (s[0] == 0x0100 && s[1] == 0 && s[2] == 0 && s[3] == 0); // 100::/64 (discard)
            !is_non_public
        }
    }
}

pub fn is_blocked_hostname(host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    h.is_empty()
        || h == "localhost"
        || h.ends_with(".localhost")
        || h.ends_with(".local")
        || h.ends_with(".internal")
        || h == "ip6-localhost"
        || h == "ip6-loopback"
}

/// Custom DNS resolver for reqwest that validates every resolved IP before returning
/// the validated SocketAddrs directly to reqwest, preventing DNS rebinding (TOCTOU).
#[derive(Debug, Clone, Copy)]
pub struct PublicDnsResolver {
    allow_private: bool,
}

impl PublicDnsResolver {
    pub fn new(allow_private: bool) -> Self {
        Self { allow_private }
    }
}

impl Resolve for PublicDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let allow_private = self.allow_private;
        Box::pin(async move {
            if !allow_private && is_blocked_hostname(&host) {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Adressen im lokalen Netz sind nicht erlaubt.",
                )) as Box<dyn std::error::Error + Send + Sync>);
            }
            let resolved: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?
                .collect();
            if resolved.is_empty() {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "Der Host der URL konnte nicht aufgelöst werden.",
                )) as Box<dyn std::error::Error + Send + Sync>);
            }
            if !allow_private && resolved.iter().any(|addr| !is_public(addr.ip())) {
                return Err(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "Adressen im lokalen Netz sind nicht erlaubt.",
                )) as Box<dyn std::error::Error + Send + Sync>);
            }
            let addrs: Addrs = Box::new(resolved.into_iter());
            Ok(addrs)
        })
    }
}

/// Validates a redirect target URL against scheme, port, host, and public-IP rules.
pub fn validate_redirect_url(url: &Url, allow_private: bool) -> Result<(), &'static str> {
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Nur http- und https-Weiterleitungen sind erlaubt.");
    }
    if url.port() == Some(0) {
        return Err("Ungültiger Port in der Weiterleitung.");
    }
    match url.host() {
        None => return Err("Weiterleitung ohne gültigen Host."),
        Some(url::Host::Ipv4(ip)) => {
            if !allow_private && !is_public(IpAddr::V4(ip)) {
                return Err("Weiterleitung in das lokale Netz ist nicht erlaubt.");
            }
        }
        Some(url::Host::Ipv6(ip)) => {
            if !allow_private && !is_public(IpAddr::V6(ip)) {
                return Err("Weiterleitung in das lokale Netz ist nicht erlaubt.");
            }
        }
        Some(url::Host::Domain(d)) => {
            if !allow_private && is_blocked_hostname(d) {
                return Err("Weiterleitung an einen lokalen Hostnamen ist nicht erlaubt.");
            }
        }
    }
    Ok(())
}

/// Redirects are followed (max 5) and every hop is validated against scheme and SSRF rules.
/// Combined with `PublicDnsResolver`, every resolved redirect target is also checked at connect time.
pub fn redirect_policy(allow_private: bool) -> redirect::Policy {
    redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("Zu viele Weiterleitungen.");
        }
        if let Err(msg) = validate_redirect_url(attempt.url(), allow_private) {
            return attempt.error(msg);
        }
        attempt.follow()
    })
}

pub async fn guard_public_url(state: &AppState, raw: &str) -> AppResult<Url> {
    let url = Url::parse(raw.trim()).map_err(|_| AppError::bad("Ungültige URL."))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::bad("Nur http- und https-Adressen sind erlaubt."));
    }
    if url.port() == Some(0) {
        return Err(AppError::bad("Ungültiger Port in der URL."));
    }
    let host_str = url
        .host_str()
        .ok_or_else(|| AppError::bad("Die URL enthält keinen Host."))?
        .to_string();
    if state.config.allow_private_urls {
        return Ok(url);
    }
    match url.host() {
        Some(url::Host::Ipv4(ip)) => {
            if !is_public(IpAddr::V4(ip)) {
                return Err(AppError::bad("Adressen im lokalen Netz sind nicht erlaubt."));
            }
            return Ok(url);
        }
        Some(url::Host::Ipv6(ip)) => {
            if !is_public(IpAddr::V6(ip)) {
                return Err(AppError::bad("Adressen im lokalen Netz sind nicht erlaubt."));
            }
            return Ok(url);
        }
        Some(url::Host::Domain(d)) => {
            if is_blocked_hostname(d) {
                return Err(AppError::bad("Adressen im lokalen Netz sind nicht erlaubt."));
            }
        }
        None => return Err(AppError::bad("Die URL enthält keinen Host.")),
    }

    let port = url.port_or_known_default().unwrap_or(443);
    let host_for_lookup = host_str.trim_start_matches('[').trim_end_matches(']').to_string();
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
    if state.config.auth_mode == crate::config::AuthMode::Demo {
        return Err(AppError::bad("In der Demo werden keine Adressen abgerufen."));
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn is_public_blocks_all_reserved_ipv4_and_ipv6_ranges() {
        let non_public = [
            // IPv4 reserved / private / loopback / multicast / CGNAT / doc / benchmarking
            "0.0.0.0",
            "0.12.34.56",
            "10.0.0.1",
            "10.255.255.255",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "127.255.255.254",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.254",
            "192.0.0.1",
            "192.0.2.10",
            "192.168.1.1",
            "198.18.0.1",
            "198.19.255.254",
            "198.51.100.42",
            "203.0.113.7",
            "224.0.0.1",
            "239.255.255.250",
            "240.0.0.1",
            "255.255.255.255",
            // IPv6 unspecified / loopback / ULA / link-local / site-local / multicast / doc / NAT64 / 6to4 / Teredo / discard / IPv4-mapped
            "::",
            "::1",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "fec0::1",
            "ff02::1",
            "2001:db8::1",
            "64:ff9b::192.0.2.1",
            "64:ff9b:1::1",
            "2002:c000:0204::1",
            "2001:0::1",
            "100::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:169.254.169.254",
        ];
        for raw in non_public {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_public(ip), "expected {raw} to be blocked as non-public");
        }

        let public = [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "100.63.255.255",
            "100.128.0.1",
            "172.15.255.255",
            "172.32.0.1",
            "198.17.255.255",
            "198.20.0.1",
            "2606:2800:220:1:248:1893:25c8:1946",
            "::ffff:93.184.216.34",
        ];
        for raw in public {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_public(ip), "expected {raw} to be allowed as public");
        }
    }

    #[test]
    fn validate_redirect_url_rejects_bad_schemes_hosts_and_private_ips() {
        let rejected = [
            "file:///etc/passwd",
            "ftp://example.com/file.epub",
            "gopher://127.0.0.1:6379/_INFO",
            "http://localhost/admin",
            "https://sub.localhost/secret",
            "http://printer.local/status",
            "http://metadata.internal/latest",
            "http://127.0.0.1/secret",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.5/internal",
            "http://[::1]/secret",
            "http://[::ffff:127.0.0.1]/secret",
            "https://example.com:0/badport",
        ];
        for raw in rejected {
            let url = Url::parse(raw).unwrap();
            assert!(
                validate_redirect_url(&url, false).is_err(),
                "expected redirect to {raw} to be rejected"
            );
        }

        let allowed = [
            "https://example.com/cover.jpg",
            "http://93.184.216.34/book.epub",
            "https://[2606:2800:220:1:248:1893:25c8:1946]/book.epub",
        ];
        for raw in allowed {
            let url = Url::parse(raw).unwrap();
            assert!(
                validate_redirect_url(&url, false).is_ok(),
                "expected redirect to {raw} to be allowed"
            );
        }
    }

    #[tokio::test]
    async fn public_dns_resolver_rejects_localhost() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = hits.clone();
        let srv = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                hits_srv.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 512];
                let _ = sock.read(&mut buf).await;
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                    .await;
            }
        });

        let client = reqwest::Client::builder()
            .dns_resolver(Arc::new(PublicDnsResolver::new(false)))
            .redirect(redirect_policy(false))
            .build()
            .unwrap();

        let res = client.get(format!("http://localhost:{port}/test")).send().await;
        assert!(res.is_err(), "PublicDnsResolver must reject localhost");
        assert_eq!(hits.load(Ordering::SeqCst), 0, "blocked request must never reach localhost");
        srv.abort();
    }

    #[tokio::test]
    async fn redirect_policy_rejects_private_redirect_and_excessive_hops() {
        // Test 1: redirect to 127.0.0.1 must error (not stop silently with 302)
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let srv = tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let resp = if first_line.contains("GET /to-private") {
                    format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/secret\r\nContent-Length: 0\r\n\r\n"
                    )
                } else if first_line.contains("GET /to-localhost") {
                    format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://sub.localhost:{port}/secret\r\nContent-Length: 0\r\n\r\n"
                    )
                } else if first_line.contains("GET /to-file") {
                    "HTTP/1.1 302 Found\r\nLocation: file:///etc/passwd\r\nContent-Length: 0\r\n\r\n".to_string()
                } else if first_line.contains("GET /loop") {
                    format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/loop\r\nContent-Length: 0\r\n\r\n"
                    )
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nsecret".to_string()
                };
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let client_strict = reqwest::Client::builder()
            .redirect(redirect_policy(false))
            .build()
            .unwrap();

        let err_priv = client_strict
            .get(format!("http://127.0.0.1:{port}/to-private"))
            .send()
            .await
            .expect_err("redirect to 127.0.0.1 must fail with error");
        assert!(err_priv.is_redirect(), "expected redirect error, got: {err_priv}");

        let err_local = client_strict
            .get(format!("http://127.0.0.1:{port}/to-localhost"))
            .send()
            .await
            .expect_err("redirect to sub.localhost must fail with error");
        assert!(err_local.is_redirect(), "expected redirect error, got: {err_local}");

        // reqwest either rejects non-http(s) schemes via policy error or stops at 302 without following.
        match client_strict
            .get(format!("http://127.0.0.1:{port}/to-file"))
            .send()
            .await
        {
            Err(e) => assert!(e.is_redirect(), "expected redirect error, got: {e}"),
            Ok(resp) => assert!(
                resp.status().is_redirection(),
                "file:// redirect must never be followed, got status {}",
                resp.status()
            ),
        }

        // Test 2: exceeding 5 redirect hops fails even when allow_private=true
        let client_priv = reqwest::Client::builder()
            .redirect(redirect_policy(true))
            .build()
            .unwrap();
        let err_loop = client_priv
            .get(format!("http://127.0.0.1:{port}/loop"))
            .send()
            .await
            .expect_err("redirect loop beyond 5 hops must fail");
        assert!(err_loop.is_redirect(), "expected redirect error, got: {err_loop}");

        srv.abort();
    }
}
