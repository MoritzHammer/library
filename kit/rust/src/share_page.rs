//! Öffentliche Seite eines Regals als HTML samt den Regeln, was der Browser darauf laden darf.
//!
//! Die Datei kommt ohne andere Crates aus, auch Apps ohne dieses Crate nutzen sie.

const PAGE: &str = include_str!("share.html");
const MAX_URL: usize = 500;

fn escape(raw: &str) -> String {
    raw.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// `script` ist `shelf-page` für die ganze Seite oder `shelf-embed` für das Element zum Einbetten.
pub fn html(script: &str, title: &str, text: &str) -> String {
    // Der Titel kommt zuletzt, sonst könnte darin selbst ein Platzhalter stehen.
    PAGE.replace("{{script}}", script).replace("{{text}}", &escape(text)).replace("{{title}}", &escape(title))
}

/// Adresse eines zweiten Regals ohne alles nach dem Pfad. Erlaubt sind nur Zeichen, die auch in einer Kopfzeile sicher sind.
/// Der Server ruft sie nie selbst auf.
pub fn partner_url(raw: &str) -> Option<String> {
    let url = raw.trim().split(['?', '#']).next()?.trim_end_matches('/');
    let url = url.strip_suffix("/einbetten").unwrap_or(url);
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let (host, path) = rest.split_once('/')?;
    let (name, port) = host.split_once(':').unwrap_or((host, "443"));
    let fine = |text: &str, extra: &str| !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c));
    (url.len() <= MAX_URL && fine(name, "-.") && port.parse::<u16>().is_ok() && fine(port, "") && fine(path, "-_/")).then(|| url.to_string())
}

/// Ursprung einer Adresse aus `partner_url`.
fn origin(url: &str) -> &str {
    let start = url.find("://").map_or(0, |at| at + 3);
    url[start..].find('/').map_or(url, |at| &url[..start + at])
}

/// Content-Security-Policy der Seite. `img` nennt weitere Bildquellen der App. Mit zweitem Regal darf der Browser auch dort
/// laden, und zwar Bilder von überall: Woher dessen Cover kommen, weiß nur das zweite Regal. Nur das Element zum Einbetten
/// darf in fremden Seiten stehen. Es hat keine Knöpfe, die etwas ändern.
pub fn csp(img: &str, partner: Option<&str>, embed: bool) -> String {
    let (images, connect) = partner.map_or((String::new(), String::new()), |url| (format!(" https: {}", origin(url)), format!(" {}", origin(url))));
    let frames = if embed { "*" } else { "'self'" };
    format!(
        "default-src 'self'; img-src 'self' data: blob: {img}{images}; connect-src 'self'{connect}; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors {frames}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zweites_regal_nur_mit_sauberer_adresse() {
        for (raw, want) in [
            (" https://buch.example.org/s/r/ab-C_1?ordnung=farbe ", Some("https://buch.example.org/s/r/ab-C_1")),
            ("http://192.168.1.5:8080/ext/regal/x/einbetten", Some("http://192.168.1.5:8080/ext/regal/x")),
            ("https://a.de", None),
            ("javascript://a.de/x", None),
            ("https://nutzer@a.de/x", None),
            ("https://a.de; script-src */x", None),
            ("https://a.de:99999/x", None),
            ("https://a.de:/x", None),
            ("https://a.de/x\r\ny", None),
        ] {
            assert_eq!(partner_url(raw).as_deref(), want, "{raw}");
        }
    }

    #[test]
    fn nur_das_element_darf_in_fremde_seiten() {
        let plain = csp("", None, false);
        assert!(plain.contains("connect-src 'self';") && plain.ends_with("frame-ancestors 'self'"));
        let pair = csp("", Some("https://a.de:8443/s/r/x"), true);
        assert!(pair.contains("connect-src 'self' https://a.de:8443;") && pair.ends_with("frame-ancestors *"), "{pair}");
        assert!(html("shelf-page", "<b>{{text}}", "3 Bücher").contains("<title>&lt;b&gt;{{text}}</title>"));
    }
}
