//! Abrufe fremder Adressen, z. B. einer Film-Datenbank. Der einzige Weg nach draußen.
//!
//! Nur `https`, keine Adressen im eigenen Netz. Ausgenommen sind die Dienste, die der Betreiber in `LAN_SERVICES` mit Name
//! und Port nennt, z. B. `radicale:5232`. Zu ihnen geht auch `http`. Geprüft wird die Adresse, jede Weiterleitung und jede aufgelöste IP
//! direkt beim Verbinden, damit ein Name nicht zwischen Prüfung und Abruf umziehen kann. Zeit und Größe sind begrenzt.

use std::{net::{IpAddr, SocketAddr}, sync::Arc, time::Duration};

use reqwest::{dns::{Addrs, Name, Resolve, Resolving}, redirect, Client, Method, StatusCode, Url};
use serde::de::DeserializeOwned;
use sqlx::SqlitePool;

use crate::{AppError, AppResult, Kit, LanService};

const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REDIRECTS: usize = 5;
const MAX_JSON: usize = 5 * 1024 * 1024;

#[derive(Clone)]
pub struct Fetcher {
    http: Client,
    db: SqlitePool,
    guard: Guard,
}

/// Eine Anfrage an einen Dienst, deren Antwort im Zwischenspeicher landet.
pub struct ApiRequest<'a> {
    /// Schlüssel im Zwischenspeicher, z. B. `tmdb/movie/603`. Alle Nutzer teilen ihn, also nie für persönliche Antworten.
    pub key: &'a str,
    pub url: &'a str,
    /// Zugang als Kopfzeile `Authorization: Bearer`. Er steht damit weder in der Adresse noch im Log.
    pub bearer: Option<&'a str>,
    /// So lange gilt eine gespeicherte Antwort als frisch.
    pub max_age: Duration,
}

/// Zugang zu einem Dienst, immer als Kopfzeile. Bei einer Weiterleitung zu einem anderen Server fällt er weg.
#[derive(Clone, Copy, Default)]
pub enum Access<'a> {
    #[default]
    None,
    Bearer(&'a str),
    Basic { user: &'a str, password: &'a str },
}

/// Eine einzelne Anfrage ohne Zwischenspeicher, auch zum Schreiben. Für persönliche Daten der richtige Weg.
pub struct Call<'a> {
    /// Auch eigene wie `Method::from_bytes(b"PROPFIND")`.
    pub method: Method,
    pub url: &'a str,
    pub access: Access<'a>,
    pub headers: &'a [(&'a str, &'a str)],
    pub body: Vec<u8>,
    /// Größte erlaubte Antwort in Bytes.
    pub max: usize,
}

impl<'a> Call<'a> {
    pub fn new(method: Method, url: &'a str) -> Self {
        Self { method, url, access: Access::None, headers: &[], body: Vec::new(), max: MAX_JSON }
    }
}

pub struct Answer {
    pub status: StatusCode,
    pub body: Vec<u8>,
}

impl Fetcher {
    pub fn new(kit: &Kit) -> anyhow::Result<Self> {
        Self::build(kit, Guard { strict: true, lan: kit.config.lan_services.clone().into() })
    }

    /// Lässt den eigenen Rechner zu, damit Tests einen nachgebauten Dienst abfragen können.
    #[cfg(any(test, feature = "testing"))]
    pub fn for_tests(kit: &Kit) -> anyhow::Result<Self> {
        Self::build(kit, Guard { strict: false, lan: Arc::default() })
    }

    fn build(kit: &Kit, guard: Guard) -> anyhow::Result<Self> {
        let on_redirect = guard.clone();
        let http = Client::builder()
            .user_agent(concat!("bauhaus-kit/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(5))
            .timeout(TIMEOUT)
            // Ein Proxy aus der Umgebung würde die Prüfung der IP umgehen.
            .no_proxy()
            .dns_resolver(Arc::new(guard.clone()))
            .redirect(redirect::Policy::custom(move |attempt| {
                if attempt.previous().len() > MAX_REDIRECTS {
                    return attempt.error("Zu viele Weiterleitungen.");
                }
                match on_redirect.check(attempt.url()) {
                    Ok(()) => attempt.follow(),
                    Err(reason) => attempt.error(reason),
                }
            }))
            .build()?;
        Ok(Self { http, db: kit.db.clone(), guard })
    }

    /// Prüft eine Adresse, die ein Nutzer speichern will, ohne sie abzurufen.
    pub fn check(&self, url: &str) -> AppResult<()> {
        let url = Url::parse(url.trim()).map_err(|_| AppError::bad("Das ist keine gültige Adresse."))?;
        self.guard.check(&url).map_err(AppError::bad)
    }

    #[cfg(feature = "notify")]
    pub(crate) fn is_strict(&self) -> bool {
        self.guard.strict
    }

    /// Schickt eine Anfrage und gibt jede Antwort zurück, auch Fehler wie 404. Nur wenn keine kommt, ist es ein `Err`.
    pub async fn send(&self, call: Call<'_>) -> AppResult<Answer> {
        let (status, body) = self.request(call).await?;
        Ok(Answer { status, body })
    }

    /// Lädt höchstens `max` Bytes, z. B. ein Bild von einer Adresse, die ein Nutzer eingibt.
    pub async fn bytes(&self, url: &str, max: usize) -> AppResult<Vec<u8>> {
        self.load(url, None, max).await
    }

    /// Antwort eines Dienstes als JSON. Frisch aus dem Zwischenspeicher, sonst vom Dienst.
    /// Fällt der Dienst aus, kommt die letzte bekannte Antwort, egal wie alt.
    pub async fn json<T: DeserializeOwned>(&self, req: ApiRequest<'_>) -> AppResult<T> {
        let known: Option<(Vec<u8>, i64)> = sqlx::query_as("SELECT body, unixepoch() - fetched_at FROM kit_cache WHERE key = ?")
            .bind(req.key)
            .fetch_optional(&self.db)
            .await?;
        if let Some((body, age)) = &known {
            if u64::try_from(*age).is_ok_and(|age| age < req.max_age.as_secs()) {
                // Passt der Aufbau nach einem Update der App nicht mehr, wird neu geladen.
                if let Ok(value) = serde_json::from_slice(body) {
                    return Ok(value);
                }
            }
        }
        let loaded = self.load(req.url, req.bearer, MAX_JSON).await.and_then(|body| {
            let value = serde_json::from_slice(&body).map_err(|err| {
                tracing::warn!(key = req.key, %err, "unexpected answer from service");
                AppError::Upstream("Der Dienst hat unerwartet geantwortet.".into())
            })?;
            Ok((body, value))
        });
        match (loaded, known) {
            (Ok((body, value)), _) => {
                sqlx::query("INSERT OR REPLACE INTO kit_cache (key, body, fetched_at) VALUES (?, ?, unixepoch())")
                    .bind(req.key)
                    .bind(body)
                    .execute(&self.db)
                    .await?;
                Ok(value)
            }
            (Err(err @ AppError::Upstream(_)), Some((body, _))) => serde_json::from_slice(&body).map_err(|_| err),
            (Err(err), _) => Err(err),
        }
    }

    async fn load(&self, raw: &str, bearer: Option<&str>, max: usize) -> AppResult<Vec<u8>> {
        let access = bearer.map_or(Access::None, Access::Bearer);
        let (status, body) = self.request(Call { access, max, ..Call::new(Method::GET, raw) }).await?;
        match status {
            StatusCode::NOT_FOUND | StatusCode::GONE => Err(AppError::NotFound),
            status if !status.is_success() => {
                let host = Url::parse(raw.trim()).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
                tracing::warn!(host, %status, "service answered with an error");
                Err(AppError::Upstream(format!("{host} antwortet gerade nicht.")))
            }
            _ => Ok(body),
        }
    }

    async fn request(&self, call: Call<'_>) -> AppResult<(StatusCode, Vec<u8>)> {
        let url = Url::parse(call.url.trim()).map_err(|_| AppError::bad("Das ist keine gültige Adresse."))?;
        self.guard.check(&url).map_err(AppError::bad)?;
        let host = url.host_str().unwrap_or_default().to_string();
        let down = |err: reqwest::Error| {
            // Ohne Adresse: Sie kann einen Schlüssel enthalten.
            tracing::warn!(host, error = ?err.without_url(), "request to service failed");
            AppError::Upstream(format!("{host} antwortet gerade nicht."))
        };
        let mut req = self.http.request(call.method, url);
        for (name, value) in call.headers {
            req = req.header(*name, *value);
        }
        req = match call.access {
            Access::None => req,
            Access::Bearer(token) => req.bearer_auth(token),
            Access::Basic { user, password } => req.basic_auth(user, Some(password)),
        };
        if !call.body.is_empty() {
            req = req.body(call.body);
        }
        let mut resp = req.send().await.map_err(down)?;
        let status = resp.status();
        // Gezählt wird, was ankommt. Der Angabe im Kopf ist nicht zu trauen, gepackt kann sie viel kleiner sein.
        let mut body = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(down)? {
            if body.len() + chunk.len() > call.max {
                return Err(AppError::bad("Die Datei ist zu groß."));
            }
            body.extend_from_slice(&chunk);
        }
        Ok((status, body))
    }
}

#[derive(Clone)]
struct Guard {
    strict: bool,
    lan: Arc<[LanService]>,
}

impl Guard {
    fn check(&self, url: &Url) -> Result<(), &'static str> {
        const LOCAL: &str = "Adressen im eigenen Netz sind nicht erlaubt.";
        if !self.strict {
            return Ok(());
        }
        if let Some(host) = url.host_str().map(|h| h.trim_matches(['[', ']'])) {
            let mut same_host = self.lan.iter().filter(|s| s.host == host).peekable();
            if same_host.peek().is_some() {
                let port = url.port_or_known_default();
                // Der Name ist freigegeben, aber nur mit seinem Port. Die Auflösung unten kennt den Port nicht mehr.
                return if matches!(url.scheme(), "http" | "https") && same_host.any(|s| Some(s.port) == port) { Ok(()) } else { Err(LOCAL) };
            }
        }
        if url.scheme() != "https" {
            return Err("Nur Adressen mit https sind erlaubt.");
        }
        let ip = match url.host_str().map(|h| h.trim_matches(['[', ']'])) {
            None => return Err("Das ist keine gültige Adresse."),
            Some(host) if local_name(host) => return Err(LOCAL),
            Some(host) => host.parse::<IpAddr>().ok(),
        };
        // Steht die IP direkt in der Adresse, fragt niemand nach dem Namen.
        if ip.is_some_and(|ip| !is_public(ip)) { Err(LOCAL) } else { Ok(()) }
    }
}

impl Resolve for Guard {
    fn resolve(&self, name: Name) -> Resolving {
        let strict = self.strict && !self.lan.iter().any(|s| s.host == name.as_str().to_ascii_lowercase());
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0)).await?.collect();
            if strict && found.iter().any(|a| !is_public(a.ip())) {
                return Err("address in private network".into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

fn local_name(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    h.is_empty() || h == "localhost" || [".localhost", ".local", ".internal", ".lan", ".home.arpa"].iter().any(|end| h.ends_with(end))
}

/// Alles, was nicht im Internet liegt oder dorthin umgeleitet werden kann, gilt als eigenes Netz.
fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !matches!(
            v4.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
        ),
        // Vergeben ist nur 2000::/3. Darin fallen Übergangstechniken und Beispielnetze weg.
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_public(IpAddr::V4(v4)),
            None => {
                let s = v6.segments();
                s[0] & 0xe000 == 0x2000 && s[0] != 0x2002 && !(s[0] == 0x2001 && (s[1] < 0x0200 || s[1] == 0x0db8)) && s[0] != 0x3fff
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nur_https_ins_internet() {
        let check = |url: &str| Guard { strict: true, lan: Arc::default() }.check(&Url::parse(url).unwrap()).is_ok();
        for ok in ["https://api.example.org/3/movie", "https://93.184.216.34/", "https://[2606:4700::1111]/"] {
            assert!(check(ok), "{ok}");
        }
        for bad in [
            "http://api.example.org/", "ftp://example.org/", "https://localhost/", "https://nas.local/", "https://nas.lan./",
            "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://10.0.0.5:8080/", "https://192.168.1.1/",
            "https://172.31.0.1/", "https://169.254.169.254/latest", "https://100.64.0.1/", "https://[::1]/", "https://[::]/",
            "https://[fd00::1]/", "https://[fe80::1]/", "https://[::ffff:10.0.0.1]/", "https://[64:ff9b::a00:1]/", "https://[2002:a00:1::]/",
        ] {
            assert!(!check(bad), "{bad}");
        }
    }

    #[tokio::test]
    async fn name_der_ins_eigene_netz_zeigt_wird_beim_verbinden_abgelehnt() {
        let name = || "localhost".parse::<Name>().unwrap();
        let guard = |strict| Guard { strict, lan: Arc::default() };
        assert!(guard(true).resolve(name()).await.is_err());
        assert!(guard(false).resolve(name()).await.is_ok());
    }

    #[tokio::test]
    async fn im_heimnetz_nur_genannte_dienste_mit_ihrem_port() {
        let guard = Guard { strict: true, lan: crate::config::parse_lan("localhost:5232, 192.168.1.5:80,[fd00::1]:8080").unwrap().into() };
        let check = |url: &str| guard.check(&Url::parse(url).unwrap()).is_ok();
        for ok in ["http://localhost:5232/kalender", "http://LOCALHOST:5232/", "http://192.168.1.5/", "http://[fd00::1]:8080/", "https://example.org/"] {
            assert!(check(ok), "{ok}");
        }
        for bad in ["http://localhost/", "https://localhost/", "http://localhost:5233/", "https://192.168.1.5/", "http://192.168.1.6/", "http://radicale:5232/", "http://example.org/", "ftp://localhost:5232/"] {
            assert!(!check(bad), "{bad}");
        }
        assert!(guard.resolve("localhost".parse().unwrap()).await.is_ok());
        for bad in ["radicale", "http://radicale:5232", "*:80", "radicale:0", ":80"] {
            assert!(crate::config::parse_lan(bad).is_err(), "{bad}");
        }
    }
}
