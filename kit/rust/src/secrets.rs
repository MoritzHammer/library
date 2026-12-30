//! Geheimnisse, die am Server liegen müssen (Zugang zu ntfy, Passwort eines Kalenders), verschlüsselt in der Datenbank.
//!
//! Der Schlüssel kommt aus `SECRET_KEY` oder liegt in `DATA_DIR/secret.key`, nie in der Datenbank. Eine Sicherung allein
//! verrät damit nichts. Ohne den Schlüssel sind die Werte verloren, der Nutzer gibt sie dann neu ein.

use std::{io::Write as _, os::unix::fs::OpenOptionsExt as _, path::Path};

use aes_gcm::{aead::{Aead, KeyInit, Payload}, Aes256Gcm};
use anyhow::{anyhow, bail, Context};
use base64ct::{Base64UrlUnpadded, Encoding};
use sha2::{Digest, Sha256};

use crate::config::var;

const PREFIX: &str = "v1:";
const NONCE: usize = 12;

pub struct Secrets {
    cipher: Aes256Gcm,
}

impl Secrets {
    pub(crate) fn load(data_dir: &Path) -> anyhow::Result<Self> {
        let key: [u8; 32] = match var("SECRET_KEY") {
            Some(text) if text.len() < 32 => bail!("SECRET_KEY braucht mindestens 32 zufällige Zeichen, z. B. aus „openssl rand -hex 32“."),
            Some(text) => Sha256::digest(text.as_bytes()).into(),
            None => key_file(&data_dir.join("secret.key"))?,
        };
        Ok(Self { cipher: Aes256Gcm::new(&key.into()) })
    }

    /// `purpose` nennt Ort und Besitzer, z. B. `ntfy/17`. Derselbe Text öffnet den Wert wieder, ein anderer nicht.
    /// So lässt sich ein verschlüsselter Wert nicht in die Zeile eines anderen Nutzers kopieren.
    pub fn seal(&self, purpose: &str, plain: &str) -> anyhow::Result<String> {
        let nonce: [u8; NONCE] = random()?;
        let mut out = nonce.to_vec();
        let payload = Payload { msg: plain.as_bytes(), aad: purpose.as_bytes() };
        out.extend(self.cipher.encrypt(&nonce.into(), payload).map_err(|_| anyhow!("Verschlüsseln fehlgeschlagen"))?);
        Ok(format!("{PREFIX}{}", Base64UrlUnpadded::encode_string(&out)))
    }

    /// Scheitert, wenn der Wert beschädigt ist oder der Schlüssel gewechselt hat.
    pub fn open(&self, purpose: &str, sealed: &str) -> anyhow::Result<String> {
        const BROKEN: &str = "Gespeichertes Geheimnis nicht lesbar. Passt SECRET_KEY oder secret.key noch?";
        let raw = sealed.strip_prefix(PREFIX).and_then(|b| Base64UrlUnpadded::decode_vec(b).ok()).filter(|r| r.len() > NONCE).context(BROKEN)?;
        let (nonce, msg) = raw.split_at(NONCE);
        let nonce: [u8; NONCE] = nonce.try_into()?;
        let plain = self.cipher.decrypt(&nonce.into(), Payload { msg, aad: purpose.as_bytes() }).map_err(|_| anyhow!(BROKEN))?;
        Ok(String::from_utf8(plain)?)
    }
}

pub(crate) fn random<const N: usize>() -> anyhow::Result<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|err| anyhow!("Zufallsquelle nicht lesbar: {err}"))?;
    Ok(buf)
}

/// 256 Bit Zufall für Schlüssel und Links. Gespeichert wird davon nur `fingerprint`.
pub(crate) fn token() -> anyhow::Result<String> {
    Ok(Base64UrlUnpadded::encode_string(&random::<32>()?))
}

pub(crate) fn fingerprint(token: &str) -> String {
    Base64UrlUnpadded::encode_string(&Sha256::digest(token.as_bytes()))
}

/// Liest einen Schlüssel aus einer Datei oder legt ihn an, lesbar nur für die App. Eine beschädigte Datei wird nie
/// ersetzt: Vielleicht liegt noch eine heile Kopie bereit, und ein neuer Schlüssel machte alles Alte unlesbar.
pub(crate) fn key_file(path: &Path) -> anyhow::Result<[u8; 32]> {
    let shown = path.display();
    match std::fs::read_to_string(path) {
        Ok(text) => {
            let raw = Base64UrlUnpadded::decode_vec(text.trim()).ok();
            raw.and_then(|r| r.try_into().ok()).with_context(|| format!("{shown} ist beschädigt. Datei wiederherstellen oder löschen, dann sind gespeicherte Zugänge neu einzugeben"))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let key = random::<32>()?;
            let mut file = std::fs::File::options().write(true).create_new(true).mode(0o600).open(path).with_context(|| format!("{shown} lässt sich nicht anlegen"))?;
            file.write_all(Base64UrlUnpadded::encode_string(&key).as_bytes())?;
            file.sync_all()?;
            Ok(key)
        }
        Err(err) => Err(err).with_context(|| format!("{shown} ist nicht lesbar")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt as _;

    #[test]
    fn verschluesselt_gebunden_an_den_zweck_und_nie_mit_neuem_schluessel_ueberschrieben() {
        let dir = std::env::temp_dir().join(format!("kit-secrets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let secrets = Secrets::load(&dir).unwrap();
        let sealed = secrets.seal("ntfy/1", "geheim").unwrap();
        assert!(!sealed.contains("geheim"));
        assert_ne!(sealed, secrets.seal("ntfy/1", "geheim").unwrap());
        // Nach einem Neustart gilt derselbe Schlüssel.
        let again = Secrets::load(&dir).unwrap();
        assert_eq!(again.open("ntfy/1", &sealed).unwrap(), "geheim");
        for (purpose, value) in [("ntfy/2", sealed.as_str()), ("ntfy/1", "geheim"), ("ntfy/1", "v1:"), ("ntfy/1", &sealed[..sealed.len() - 2])] {
            assert!(again.open(purpose, value).is_err(), "{purpose} {value}");
        }

        let file = dir.join("secret.key");
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        std::fs::write(&file, "kaputt").unwrap();
        assert!(Secrets::load(&dir).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "kaputt");
    }
}
