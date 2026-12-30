//! Begrenzung der Anfragen je Absender, für alles, was ohne Anmeldung erreichbar ist. Zählt im Arbeitsspeicher.

use std::{
    collections::HashMap,
    net::{IpAddr, Ipv6Addr, SocketAddr},
    sync::Mutex,
    time::{Duration, Instant},
};

use axum::http::HeaderMap;

use crate::{AppError, AppResult, KitConfig};

/// So viele Zähler gibt es höchstens. Danach teilen sich neue Absender einen.
const MAX_ENTRIES: usize = 10_000;

/// Höchstens `max` Anfragen in `window`.
#[derive(Debug, Clone, Copy)]
pub struct Limit {
    pub name: &'static str,
    pub max: u32,
    pub window: Duration,
}

type Key = (&'static str, Option<IpAddr>);

#[derive(Default)]
pub struct Limiter {
    counts: Mutex<HashMap<Key, (Instant, u32)>>,
}

impl Limiter {
    /// Zählt eine Anfrage. Ist die Grenze erreicht, gibt es Status 429.
    pub fn hit(&self, limit: Limit, from: Option<IpAddr>) -> AppResult<()> {
        self.count(limit, from, 1, Instant::now())
    }

    /// Prüft, ohne zu zählen. Zusammen mit `hit` nach einem Fehlversuch zählen nur die Fehlversuche.
    pub fn check(&self, limit: Limit, from: Option<IpAddr>) -> AppResult<()> {
        self.count(limit, from, 0, Instant::now())
    }

    fn count(&self, limit: Limit, from: Option<IpAddr>, add: u32, now: Instant) -> AppResult<()> {
        let mut counts = self.counts.lock().unwrap_or_else(|e| e.into_inner());
        let mut key = (limit.name, from.map(network));
        if counts.len() >= MAX_ENTRIES && !counts.contains_key(&key) {
            counts.retain(|_, (end, _)| *end > now);
            if counts.len() >= MAX_ENTRIES {
                key.1 = None;
            }
        }
        // Gemerkt ist das Ende des Zeitraums, nicht sein Anfang.
        let known = counts.get(&key).filter(|(end, _)| *end > now).copied();
        let (end, used) = known.unwrap_or((now + limit.window, 0));
        if used + add.max(1) > limit.max {
            return Err(AppError::TooMany("Zu viele Anfragen. Bitte versuch es später noch einmal.".into()));
        }
        if add > 0 {
            counts.insert(key, (end, used + add));
        }
        Ok(())
    }
}

/// Ein Anschluss mit IPv6 hat ein ganzes /64-Netz und könnte sonst beliebig oft den Absender wechseln.
fn network(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(v6) => IpAddr::V6(Ipv6Addr::from_bits(v6.to_bits() & !u128::from(u64::MAX))),
        v4 => v4,
    }
}

/// Adresse des Absenders. `X-Forwarded-For` zählt nur vom eigenen Proxy, und davon der letzte fremde Eintrag:
/// Alles weiter links kann der Absender selbst hineingeschrieben haben.
pub fn client_ip(config: &KitConfig, peer: SocketAddr, headers: &HeaderMap) -> IpAddr {
    let trusted = |ip: &IpAddr| config.trusted_proxies.iter().any(|net| net.contains(ip));
    let peer = peer.ip().to_canonical();
    if !trusted(&peer) {
        return peer;
    }
    let mut last = peer;
    let lines: Vec<&str> = headers.get_all("x-forwarded-for").iter().filter_map(|v| v.to_str().ok()).collect();
    for part in lines.iter().rev().flat_map(|line| line.rsplit(',')) {
        let Ok(ip) = part.trim().parse::<IpAddr>() else { break };
        last = ip.to_canonical();
        if !trusted(&last) {
            break;
        }
    }
    last
}

#[cfg(test)]
mod tests {
    use super::*;

    const THREE: Limit = Limit { name: "test", max: 3, window: Duration::from_secs(60) };

    #[test]
    fn zaehlt_je_absender_und_vergisst_nach_dem_zeitraum() {
        let l = Limiter::default();
        let now = Instant::now();
        let ip = |s: &str| Some(s.parse().unwrap());
        for _ in 0..3 {
            assert!(l.count(THREE, ip("203.0.113.1"), 1, now).is_ok());
        }
        assert!(l.count(THREE, ip("203.0.113.1"), 1, now).is_err());
        assert!(l.count(THREE, ip("203.0.113.1"), 0, now).is_err());
        assert!(l.count(THREE, ip("203.0.113.2"), 1, now).is_ok());
        assert!(l.count(Limit { name: "anderes", ..THREE }, ip("203.0.113.1"), 1, now).is_ok());
        assert!(l.count(THREE, ip("203.0.113.1"), 1, now + Duration::from_secs(61)).is_ok());
        // Dasselbe /64-Netz ist derselbe Absender.
        for end in ["1", "2", "3"] {
            assert!(l.count(THREE, ip(&format!("2001:db8::{end}")), 1, now).is_ok());
        }
        assert!(l.count(THREE, ip("2001:db8::4"), 1, now).is_err());
        assert!(l.count(THREE, ip("2001:db8:0:1::4"), 1, now).is_ok());
    }

    #[test]
    fn viele_absender_fuellen_den_speicher_nicht() {
        let l = Limiter::default();
        let now = Instant::now();
        for i in 0..(MAX_ENTRIES as u32 + 500) {
            let _ = l.count(THREE, Some(IpAddr::from(i.to_be_bytes())), 1, now);
        }
        assert!(l.counts.lock().unwrap().len() <= MAX_ENTRIES + 1);
    }

    #[test]
    fn absender_hinter_dem_proxy() {
        let config = crate::testing::config("absender");
        let of = |peer: &str, header: Option<&str>| {
            let mut headers = HeaderMap::new();
            if let Some(h) = header {
                headers.insert("x-forwarded-for", h.parse().unwrap());
            }
            client_ip(&config, format!("{peer}:1").parse().unwrap(), &headers).to_string()
        };
        assert_eq!(of("203.0.113.9", Some("1.1.1.1")), "203.0.113.9");
        assert_eq!(of("127.0.0.1", Some("1.1.1.1, 198.51.100.7")), "198.51.100.7");
        assert_eq!(of("127.0.0.1", Some("198.51.100.7, 127.0.0.1")), "198.51.100.7");
        assert_eq!(of("127.0.0.1", Some("1.1.1.1, unsinn")), "127.0.0.1");
        assert_eq!(of("127.0.0.1", None), "127.0.0.1");
    }
}
