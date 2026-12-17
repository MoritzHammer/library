//! Übersetzt Nutzereingaben in sichere FTS5-Ausdrücke.
//!
//! Erlaubt sind nur Wörter aus Buchstaben und Ziffern. Alles andere (Anführungszeichen,
//! Operatoren, Klammern, Sternchen) trennt Wörter oder wird verworfen, daher kann die
//! erzeugte FTS-Abfrage nie einen Syntaxfehler auslösen.

pub const MIN_CHARS: usize = 3;
pub const MAX_TERMS: usize = 8;
pub const MAX_INPUT_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Term {
    /// Einzelnes Wort (in Anführungszeichen oder außerhalb).
    Word(String),
    /// Exakte Wortfolge aus `"..."`.
    Phrase(Vec<String>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedQuery {
    pub terms: Vec<Term>,
    /// Letztes Einzelwort außerhalb von Anführungszeichen wird als Präfix gesucht.
    pub prefix_last: bool,
}

/// Kleinbuchstabe ohne Diakritika (wie FTS5 `remove_diacritics 2` für die gängigen Fälle).
pub fn fold_char(c: char) -> char {
    let lc = c.to_lowercase().next().unwrap_or(c);
    match lc {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' => 'a',
        'ç' | 'ć' | 'č' => 'c',
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ę' | 'ě' => 'e',
        'ì' | 'í' | 'î' | 'ï' | 'ī' => 'i',
        'ñ' | 'ń' | 'ň' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' => 'o',
        'ù' | 'ú' | 'û' | 'ü' | 'ū' => 'u',
        'ý' | 'ÿ' => 'y',
        'š' | 'ś' => 's',
        'ž' | 'ź' | 'ż' => 'z',
        'ł' => 'l',
        'ř' => 'r',
        other => other,
    }
}

/// Zerlegt Text in Wörter (zusammenhängende Buchstaben/Ziffern), jeweils gefaltet.
pub fn words(s: &str) -> Vec<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| w.chars().map(fold_char).collect())
        .collect()
}

const OPERATOR_WORDS: &[&str] = &["AND", "OR", "NOT", "NEAR"];

/// Parst die Eingabe. `None`, wenn weniger als `MIN_CHARS` Buchstaben/Ziffern übrig bleiben.
pub fn parse(input: &str) -> Option<ParsedQuery> {
    let trimmed: String = input.trim().chars().take(MAX_INPUT_CHARS).collect();
    let mut terms: Vec<Term> = Vec::new();
    let mut prefix_last = false;
    let mut in_quote = false;
    let mut phrase: Vec<String> = Vec::new();
    let mut plain = String::new();

    let flush_plain = |plain: &mut String, terms: &mut Vec<Term>, prefix_last: &mut bool| {
        for raw in plain.split(|c: char| !c.is_alphanumeric()) {
            if raw.is_empty() || OPERATOR_WORDS.contains(&raw) {
                continue;
            }
            terms.push(Term::Word(raw.chars().map(fold_char).collect()));
            *prefix_last = true;
        }
        plain.clear();
    };
    let flush_phrase = |phrase: &mut Vec<String>, text: &mut String, terms: &mut Vec<Term>, prefix_last: &mut bool| {
        let ws = words(text);
        text.clear();
        if ws.is_empty() {
            return;
        }
        // Nach einer Phrase gilt kein Präfix mehr am Ende.
        *prefix_last = false;
        if ws.len() == 1 {
            terms.push(Term::Word(ws.into_iter().next().unwrap_or_default()));
        } else {
            terms.push(Term::Phrase(ws));
        }
        phrase.clear();
    };

    let mut quote_text = String::new();
    for ch in trimmed.chars() {
        if ch == '"' {
            if in_quote {
                flush_phrase(&mut phrase, &mut quote_text, &mut terms, &mut prefix_last);
                in_quote = false;
            } else {
                flush_plain(&mut plain, &mut terms, &mut prefix_last);
                in_quote = true;
            }
            continue;
        }
        if in_quote {
            quote_text.push(ch);
        } else {
            plain.push(ch);
        }
    }
    if in_quote {
        // Ungeschlossene Anführungszeichen: Rest als Phrase behandeln.
        flush_phrase(&mut phrase, &mut quote_text, &mut terms, &mut prefix_last);
    } else {
        flush_plain(&mut plain, &mut terms, &mut prefix_last);
    }

    // Präfix nur, wenn das letzte Element ein Einzelwort von außen ist.
    if !matches!(terms.last(), Some(Term::Word(_))) {
        prefix_last = false;
    }
    terms.truncate(MAX_TERMS);

    let total_chars: usize = trimmed.chars().filter(|c| c.is_alphanumeric()).count();
    if terms.is_empty() || total_chars < MIN_CHARS {
        return None;
    }
    Some(ParsedQuery { terms, prefix_last })
}

/// FTS5-Ausdruck. Jedes Wort steht in Anführungszeichen, damit keine Operatoren greifen.
pub fn to_fts(q: &ParsedQuery) -> String {
    let last = q.terms.len().saturating_sub(1);
    let mut parts: Vec<String> = Vec::with_capacity(q.terms.len());
    for (i, term) in q.terms.iter().enumerate() {
        match term {
            Term::Word(w) => {
                if q.prefix_last && i == last {
                    parts.push(format!("\"{w}\"*"));
                } else {
                    parts.push(format!("\"{w}\""));
                }
            }
            Term::Phrase(ws) => parts.push(format!("\"{}\"", ws.join(" "))),
        }
    }
    parts.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(s: &str) -> Term {
        Term::Word(s.into())
    }

    #[test]
    fn umlaute_und_diakritika_werden_gefaltet() {
        let q = parse("Grüße").unwrap();
        assert_eq!(q.terms, vec![w("gruße")]);
        assert_eq!(words("Café Ärger"), vec!["cafe", "arger"]);
    }

    #[test]
    fn letztes_wort_ist_praefix() {
        let q = parse("herr der ring").unwrap();
        assert_eq!(to_fts(&q), "\"herr\" \"der\" \"ring\"*");
    }

    #[test]
    fn phrase_in_anfuehrungszeichen_ohne_praefix() {
        let q = parse("\"der Herr der Ringe\"").unwrap();
        assert_eq!(q.terms, vec![Term::Phrase(vec!["der".into(), "herr".into(), "der".into(), "ringe".into()])]);
        assert_eq!(to_fts(&q), "\"der herr der ringe\"");
    }

    #[test]
    fn operatoren_und_sonderzeichen_werden_entschaerft() {
        for input in ["AND (", "a OR b NOT c", "NEAR/2 drache", "\"offen", "dra* OR ^x", "x:(y) \"\"", "--- ** ((("] {
            if let Some(q) = parse(input) {
                let fts = to_fts(&q);
                assert!(!fts.contains('('), "{input}: {fts}");
                assert!(!fts.contains(':'), "{input}: {fts}");
                assert!(!fts.contains("AND"), "{input}: {fts}");
            }
        }
        // Operatoren allein ergeben keine Suche.
        assert!(parse("AND OR NOT").is_none());
        assert!(parse("((( *** \"\"").is_none());
    }

    #[test]
    fn mindestlaenge_drei_zeichen() {
        assert!(parse("ab").is_none());
        assert!(parse(" a  b ").is_none());
        assert!(parse("abc").is_some());
        assert!(parse("\"ab\"").is_none());
        assert!(parse("").is_none());
    }

    #[test]
    fn lange_eingabe_wird_begrenzt() {
        let long = "wort ".repeat(100);
        let q = parse(&long).unwrap();
        assert_eq!(q.terms.len(), MAX_TERMS);
    }
}
