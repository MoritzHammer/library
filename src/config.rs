use std::{env, path::PathBuf};

use anyhow::{bail, Context};
use axum::http::HeaderName;
use ipnet::IpNet;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthMode {
    /// Trust identity headers set by a reverse proxy in front of Authelia.
    Authelia,
    /// Single-user mode without authentication (local testing only).
    None,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub bind_addr: String,
    pub data_dir: PathBuf,
    pub database_url: String,
    pub auth_mode: AuthMode,
    pub header_user: HeaderName,
    pub header_name: HeaderName,
    pub header_email: HeaderName,
    pub default_user: String,
    pub admin_user: String,
    pub trusted_proxies: Vec<IpNet>,
    pub google_api_key: Option<String>,
    pub annas_enabled: bool,
    pub annas_base_url: Option<String>,
    pub annas_secret_key: Option<String>,
    pub max_upload_bytes: usize,
    pub page_chars: usize,
    pub allow_private_urls: bool,
    pub ingest_interval_secs: u64,
    pub opds_token: Option<String>,
    pub hardcover_api_key: Option<String>,
    pub koreader_sync_key: Option<String>,
    pub public_drops_pin: Option<String>,
    pub public_drops_allow_anonymous: bool,
    pub ebook_convert_bin: Option<String>,
    pub logout_url: Option<String>,
}

fn var(name: &str) -> Option<String> {
    env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn bool_var(name: &str) -> bool {
    var(name)
        .map(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
        .unwrap_or(false)
}

fn header(name: &str, default: &str) -> anyhow::Result<HeaderName> {
    let raw = var(name).unwrap_or_else(|| default.to_string());
    HeaderName::try_from(raw.to_ascii_lowercase()).with_context(|| format!("{name} is not a valid header name"))
}

fn parse_trusted_proxies(raw: Option<&str>) -> anyhow::Result<Vec<IpNet>> {
    let Some(list) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(Vec::new());
    };
    list.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.parse::<IpNet>()
                .or_else(|_| s.parse::<std::net::IpAddr>().map(IpNet::from))
                .with_context(|| {
                    format!("TRUSTED_PROXIES: '{s}' ist weder eine gültige IP-Adresse noch ein gültiges CIDR-Netz.")
                })
        })
        .collect()
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let data_dir = PathBuf::from(var("DATA_DIR").unwrap_or_else(|| "/data".into()));
        let database_url = var("DATABASE_URL").unwrap_or_else(|| {
            format!("sqlite://{}?mode=rwc", data_dir.join("library.sqlite").display())
        });

        let auth_mode = match var("AUTH_MODE").as_deref().unwrap_or("authelia").to_ascii_lowercase().as_str() {
            "authelia" | "proxy" | "header" => AuthMode::Authelia,
            "none" | "off" | "local" => AuthMode::None,
            other => bail!("AUTH_MODE muss 'authelia' oder 'none' sein, erhalten: '{other}'"),
        };

        let trusted_proxies = parse_trusted_proxies(var("TRUSTED_PROXIES").as_deref())?;

        let max_upload_mb: usize = var("MAX_UPLOAD_MB").map(|v| v.parse()).transpose()?.unwrap_or(500);
        let page_chars: usize = var("PAGE_CHARS").map(|v| v.parse()).transpose()?.unwrap_or(1800).max(200);
        let ingest_interval_secs: u64 = var("INGEST_INTERVAL_SECS").map(|v| v.parse()).transpose()?.unwrap_or(0);

        let annas_base_url = var("ANNAS_BASE_URL").map(|u| {
            let u = if u.starts_with("http://") || u.starts_with("https://") { u } else { format!("https://{u}") };
            u.trim_end_matches('/').to_string()
        });

        let cfg = Self {
            bind_addr: var("BIND_ADDR").unwrap_or_else(|| "0.0.0.0:8080".into()),
            data_dir,
            database_url,
            auth_mode,
            header_user: header("AUTH_HEADER_USER", "Remote-User")?,
            header_name: header("AUTH_HEADER_NAME", "Remote-Name")?,
            header_email: header("AUTH_HEADER_EMAIL", "Remote-Email")?,
            default_user: var("DEFAULT_USER").unwrap_or_else(|| "local".into()),
            admin_user: var("ADMIN_USER").unwrap_or_else(|| "moritz".into()),
            trusted_proxies,
            google_api_key: var("GOOGLE_BOOKS_API_KEY"),
            annas_enabled: bool_var("ANNAS_ENABLED"),
            annas_base_url,
            annas_secret_key: var("ANNAS_SECRET_KEY"),
            max_upload_bytes: max_upload_mb * 1024 * 1024,
            page_chars,
            allow_private_urls: bool_var("ALLOW_PRIVATE_URLS"),
            ingest_interval_secs,
            opds_token: var("OPDS_TOKEN"),
            hardcover_api_key: var("HARDCOVER_API_KEY"),
            koreader_sync_key: var("KOREADER_SYNC_KEY"),
            public_drops_pin: var("PUBLIC_DROPS_PIN"),
            public_drops_allow_anonymous: bool_var("PUBLIC_DROPS_ALLOW_UNAUTHENTICATED"),
            ebook_convert_bin: var("EBOOK_CONVERT_BIN"),
            logout_url: var("LOGOUT_URL").or_else(|| var("AUTHELIA_LOGOUT_URL")),
        };
        cfg.validate().map_err(anyhow::Error::msg)?;
        Ok(cfg)
    }

    pub fn validate(&self) -> Result<(), String> {
        if matches!(self.auth_mode, AuthMode::Authelia) {
            if self.trusted_proxies.is_empty() {
                return Err(
                    "AUTH_MODE=authelia erfordert mindestens ein gültiges Netz in TRUSTED_PROXIES (z. B. 172.18.0.2/32 oder 127.0.0.1/32)."
                        .to_string(),
                );
            }
            for net in &self.trusted_proxies {
                if net.prefix_len() == 0 {
                    tracing::warn!(
                        %net,
                        "TRUSTED_PROXIES enthält ein offenes Netz (0.0.0.0/0 oder ::/0); Remote-User-Header können dadurch von beliebigen Quellen gefälscht werden."
                    );
                }
            }
        }
        Ok(())
    }

    pub fn is_admin(&self, username: &str) -> bool {
        let u = username.trim();
        !u.is_empty() && u.eq_ignore_ascii_case(self.admin_user.trim())
    }

    pub fn annas_legacy_config(&self) -> bool {
        !self.annas_enabled && (self.annas_secret_key.is_some() || self.annas_base_url.is_some())
    }

    pub fn public_drops_public_enabled(&self) -> bool {
        self.public_drops_pin.is_some() || self.public_drops_allow_anonymous
    }

    pub fn public_drops_access_mode(&self) -> &'static str {
        if self.public_drops_pin.is_some() {
            "pin"
        } else if self.public_drops_allow_anonymous {
            "open"
        } else {
            "disabled"
        }
    }

    pub fn books_dir(&self) -> PathBuf {
        self.data_dir.join("books")
    }

    pub fn covers_dir(&self) -> PathBuf {
        self.data_dir.join("covers")
    }

    pub fn tmp_dir(&self) -> PathBuf {
        self.data_dir.join("tmp")
    }

    pub fn inbox_dir(&self) -> PathBuf {
        self.data_dir.join("inbox")
    }

    pub fn public_drops_dir(&self) -> PathBuf {
        self.data_dir.join("public_drops")
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.data_dir.join("backups")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config(auth_mode: AuthMode, trusted_proxies: Vec<IpNet>) -> Config {
        Config {
            bind_addr: "127.0.0.1:8080".into(),
            data_dir: PathBuf::from("/tmp/library-test"),
            database_url: "sqlite::memory:".into(),
            auth_mode,
            header_user: HeaderName::from_static("remote-user"),
            header_name: HeaderName::from_static("remote-name"),
            header_email: HeaderName::from_static("remote-email"),
            default_user: "local".into(),
            admin_user: "moritz".into(),
            trusted_proxies,
            google_api_key: None,
            annas_enabled: false,
            annas_base_url: None,
            annas_secret_key: None,
            max_upload_bytes: 500 * 1024 * 1024,
            page_chars: 1800,
            allow_private_urls: false,
            ingest_interval_secs: 0,
            opds_token: None,
            hardcover_api_key: None,
            koreader_sync_key: None,
            public_drops_pin: None,
            public_drops_allow_anonymous: false,
            ebook_convert_bin: None,
            logout_url: None,
        }
    }

    #[test]
    fn validate_requires_trusted_proxies_in_authelia_mode() {
        let err = test_config(AuthMode::Authelia, Vec::new())
            .validate()
            .expect_err("Authelia ohne TRUSTED_PROXIES muss fehlschlagen");
        assert!(err.contains("TRUSTED_PROXIES"), "unexpected error: {err}");

        assert!(
            test_config(AuthMode::Authelia, vec!["127.0.0.1/32".parse().unwrap()])
                .validate()
                .is_ok()
        );

        assert!(test_config(AuthMode::None, Vec::new()).validate().is_ok());
    }

    #[test]
    fn parse_trusted_proxies_rejects_invalid_cidr() {
        assert!(parse_trusted_proxies(Some("not-an-ip")).is_err());
        assert!(parse_trusted_proxies(Some("127.0.0.1/32, bad/cidr")).is_err());

        let parsed = parse_trusted_proxies(Some("127.0.0.1, 172.18.0.0/16")).unwrap();
        assert_eq!(parsed.len(), 2);
        assert!(parse_trusted_proxies(Some(" ,  , ")).unwrap().is_empty());
    }
}
