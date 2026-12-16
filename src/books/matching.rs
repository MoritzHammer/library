/// Strips parenthetical and bracketed edition notes like `(Band 1)`, `(Roman)`, `[eBook]`.
pub fn strip_brackets(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut round = 0usize;
    let mut square = 0usize;
    for c in raw.chars() {
        match c {
            '(' => round += 1,
            ')' => round = round.saturating_sub(1),
            '[' => square += 1,
            ']' => square = square.saturating_sub(1),
            _ if round == 0 && square == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

/// Strips a subtitle after `: `, ` - `, ` – `, or ` | ` when the main title has >= 3 chars.
pub fn strip_subtitle(title: &str) -> String {
    let clean = strip_brackets(title);
    for sep in [": ", " - ", " – ", " | "] {
        if let Some((head, _)) = clean.split_once(sep) {
            if head.trim().chars().count() >= 3 {
                return head.trim().to_string();
            }
        }
    }
    clean.trim().to_string()
}

fn fold_latin(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 8);
    for c in raw.to_lowercase().chars() {
        match c {
            'ä' => out.push_str("ae"),
            'ö' => out.push_str("oe"),
            'ü' => out.push_str("ue"),
            'ß' => out.push_str("ss"),
            'á' | 'à' | 'â' | 'ã' | 'å' => out.push('a'),
            'é' | 'è' | 'ê' | 'ë' => out.push('e'),
            'í' | 'ì' | 'î' | 'ï' => out.push('i'),
            'ó' | 'ò' | 'ô' | 'õ' => out.push('o'),
            'ú' | 'ù' | 'û' => out.push('u'),
            'ñ' => out.push('n'),
            'ç' => out.push('c'),
            'ý' | 'ÿ' => out.push('y'),
            _ => out.push(c),
        }
    }
    out
}

/// Extracts an explicit series/volume number (1..=50) from a title so Band 1 and Band 2
/// are never falsely merged as duplicates.
pub fn extract_explicit_volume(raw: &str) -> Option<u32> {
    let lower = fold_latin(raw);
    for marker in ["band ", "teil ", "buch ", "book ", "volume ", "vol. ", "vol ", "#"] {
        if let Some(pos) = lower.find(marker) {
            let rest = lower[pos + marker.len()..].trim_start();
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if let Ok(n) = digits.parse::<u32>() {
                if (1..=50).contains(&n) {
                    return Some(n);
                }
            }
            let word: String = rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
            let roman = match word.as_str() {
                "i" => Some(1),
                "ii" => Some(2),
                "iii" => Some(3),
                "iv" => Some(4),
                "v" => Some(5),
                "vi" => Some(6),
                "vii" => Some(7),
                "viii" => Some(8),
                "ix" => Some(9),
                "x" => Some(10),
                _ => None,
            };
            if roman.is_some() {
                return roman;
            }
        }
    }
    // Check standalone small trailing integer like "Dune 2" or "Klingen-Chronik 1: Erster Teil"
    // (never years like 1984 / 2024).
    for candidate in [strip_subtitle(raw), strip_brackets(raw)] {
        let last_word = candidate
            .split(|c: char| !c.is_alphanumeric())
            .rfind(|w| !w.is_empty());
        if let Some(w) = last_word {
            if w.len() <= 2 {
                if let Ok(n) = w.parse::<u32>() {
                    if (1..=50).contains(&n) {
                        return Some(n);
                    }
                }
            }
        }
    }
    None
}

/// Normalizes a book title into clean comparable tokens (stripped of brackets, edition noise,
/// umlauts, and leading articles).
pub fn normalize_match_tokens(raw: &str) -> Vec<String> {
    let folded = fold_latin(&strip_brackets(raw));
    let mut words: Vec<String> = folded
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .filter(|w| {
            !matches!(
                *w,
                "roman"
                    | "thriller"
                    | "krimi"
                    | "novel"
                    | "ebook"
                    | "ausgabe"
                    | "sonderausgabe"
                    | "taschenbuch"
                    | "hardcover"
                    | "edition"
                    | "german"
                    | "deutsch"
                    | "neuausgabe"
                    | "unabridged"
                    | "complete"
            )
        })
        .map(str::to_string)
        .collect();
    if words.len() > 1
        && matches!(
            words[0].as_str(),
            "der" | "die" | "das" | "the" | "a" | "an" | "ein" | "eine" | "le" | "la" | "les"
        )
    {
        words.remove(0);
    }
    words
}

pub fn normalize_match_title(raw: &str) -> String {
    normalize_match_tokens(raw).join(" ")
}

pub(super) fn significant_words(tokens: &[String]) -> std::collections::HashSet<&str> {
    tokens
        .iter()
        .map(String::as_str)
        .filter(|w| {
            w.len() >= 2
                && !matches!(
                    *w,
                    "der" | "die" | "das" | "des" | "dem" | "den" | "ein" | "eine" | "einer"
                        | "und" | "oder" | "von" | "vom" | "im" | "in" | "am" | "an" | "zu"
                        | "zum" | "zur" | "fuer" | "mit" | "auf" | "aus" | "bei"
                        | "the" | "and" | "of" | "to" | "for" | "with" | "on" | "at" | "by"
                        | "band" | "teil" | "vol" | "volume" | "book" | "buch"
                )
        })
        .collect()
}

pub fn author_surnames(authors: &[String]) -> std::collections::HashSet<String> {
    let mut set = std::collections::HashSet::new();
    for raw in authors {
        for part in raw.split([';', '&']) {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            let last = if let Some((before_comma, after_comma)) = trimmed.split_once(',') {
                // "Herbert, Frank" -> "Herbert"; if multiple comma-separated full names, take last word of both.
                if after_comma.trim().split_whitespace().count() >= 2 && before_comma.trim().split_whitespace().count() >= 2 {
                    for sub in trimmed.split(',') {
                        let lw = sub.trim().split_whitespace().last().unwrap_or("");
                        let norm: String = fold_latin(lw).chars().filter(|c| c.is_alphanumeric()).collect();
                        if norm.len() >= 2 {
                            set.insert(norm);
                        }
                    }
                    continue;
                }
                before_comma.trim()
            } else {
                trimmed.split_whitespace().last().unwrap_or(trimmed)
            };
            let norm: String = fold_latin(last).chars().filter(|c| c.is_alphanumeric()).collect();
            if norm.len() >= 2 {
                set.insert(norm);
            }
        }
    }
    set
}
