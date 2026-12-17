//! Findet die Trefferstellen im Kapiteltext (aus dem EPUB gelesen) und baut Ausschnitte.
//! Ausgegeben werden Klartext und Zeichenpositionen, kein HTML.

use super::query::{fold_char, Term};

const BEFORE_CHARS: usize = 90;
const AFTER_CHARS: usize = 130;
pub const MAX_SNIPPETS_PER_CHAPTER: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snippet {
    /// Klartext des Ausschnitts (mit „…“ bei Kürzung).
    pub text: String,
    /// Hervorhebungen als Zeichenbereiche `[start, end)` im `text`.
    pub marks: Vec<(usize, usize)>,
    /// Zeichenbereich des ersten Treffers im Kapiteltext (für die Reader-Sprungmarke).
    pub chapter_start: usize,
    pub chapter_end: usize,
}

#[derive(Debug, Clone, Copy)]
struct Word {
    start: usize,
    end: usize,
    /// Index in der Wortliste.
    pos: usize,
}

struct Occ {
    /// Zeichenbereich im Kapiteltext.
    start: usize,
    end: usize,
    /// Wortindex des ersten und letzten Wortes.
    first: usize,
    last: usize,
}

fn tokenize(chars: &[char]) -> (Vec<Word>, Vec<String>) {
    let mut words = Vec::new();
    let mut folded = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if !chars[i].is_alphanumeric() {
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && chars[i].is_alphanumeric() {
            i += 1;
        }
        let pos = words.len();
        words.push(Word { start, end: i, pos });
        folded.push(chars[start..i].iter().map(|c| fold_char(*c)).collect());
    }
    (words, folded)
}

/// Alle Vorkommen eines Suchbegriffs (Wort, Präfix oder Phrase).
fn occurrences(term: &Term, prefix: bool, words: &[Word], folded: &[String]) -> Vec<Occ> {
    let mut out = Vec::new();
    match term {
        Term::Word(w) => {
            for (i, f) in folded.iter().enumerate() {
                let hit = if prefix { f.starts_with(w.as_str()) } else { f == w };
                if hit {
                    out.push(Occ { start: words[i].start, end: words[i].end, first: i, last: i });
                }
            }
        }
        Term::Phrase(ws) => {
            if ws.is_empty() || folded.len() < ws.len() {
                return out;
            }
            for i in 0..=folded.len() - ws.len() {
                if ws.iter().enumerate().all(|(k, w)| &folded[i + k] == w) {
                    let last = i + ws.len() - 1;
                    out.push(Occ { start: words[i].start, end: words[last].end, first: i, last });
                }
            }
        }
    }
    out
}

/// Sucht alle Begriffe im Kapiteltext. Liefert nur dann Ausschnitte, wenn jeder Begriff vorkommt
/// (UND-Verknüpfung wie im Index). `prefix_last` gilt für das letzte Einzelwort.
pub fn find_snippets(chars: &[char], terms: &[Term], prefix_last: bool) -> Vec<Snippet> {
    let (words, folded) = tokenize(chars);
    if words.is_empty() || terms.is_empty() {
        return Vec::new();
    }
    // Suchbegriffe gleich falten wie den Kapiteltext.
    let terms: Vec<Term> = terms
        .iter()
        .map(|t| match t {
            Term::Word(w) => Term::Word(w.chars().map(fold_char).collect()),
            Term::Phrase(ws) => Term::Phrase(ws.iter().map(|w| w.chars().map(fold_char).collect()).collect()),
        })
        .collect();
    let last_term = terms.len() - 1;
    let mut all: Vec<(usize, Occ)> = Vec::new();
    for (ti, term) in terms.iter().enumerate() {
        let prefix = prefix_last && ti == last_term;
        let occ = occurrences(term, prefix, &words, &folded);
        if occ.is_empty() {
            return Vec::new();
        }
        all.extend(occ.into_iter().map(|o| (ti, o)));
    }
    all.sort_by_key(|(_, o)| (o.start, o.end));

    let mut snippets: Vec<Snippet> = Vec::new();
    let mut covered_until = 0usize;
    for (_, first) in all.iter() {
        if snippets.len() >= MAX_SNIPPETS_PER_CHAPTER {
            break;
        }
        if first.start < covered_until {
            continue;
        }
        let (w_start, w_end) = window(chars, first.start, first.end);
        let marks: Vec<(usize, usize)> = all
            .iter()
            .map(|(_, o)| o)
            .filter(|o| o.start >= w_start && o.end <= w_end)
            .map(|o| (o.start, o.end))
            .collect();
        covered_until = w_end;

        let mut text = String::new();
        let lead = w_start > 0;
        let trail = w_end < chars.len();
        if lead {
            text.push('…');
        }
        let body: String = chars[w_start..w_end].iter().collect();
        text.push_str(body.trim());
        if trail {
            text.push('…');
        }
        // Offsets relativ zum Ausschnittstext; führende Leerzeichen des Bodys abziehen.
        let body_lead = body.chars().take_while(|c| c.is_whitespace()).count();
        let offset = usize::from(lead);
        let shift = |abs: usize| abs - w_start - body_lead + offset;
        let marks = marks
            .into_iter()
            .map(|(s, e)| (shift(s), shift(e)))
            .collect();
        snippets.push(Snippet {
            text,
            marks,
            chapter_start: first.start,
            chapter_end: first.end,
        });
    }
    snippets
}

/// Fensterbereich um einen Treffer, an Wortgrenzen gerundet.
fn window(chars: &[char], start: usize, end: usize) -> (usize, usize) {
    let mut w_start = start.saturating_sub(BEFORE_CHARS);
    if w_start > 0 {
        while w_start < start && !chars[w_start - 1].is_whitespace() {
            w_start += 1;
        }
    }
    let mut w_end = (end + AFTER_CHARS).min(chars.len());
    if w_end < chars.len() {
        while w_end > end && !chars[w_end].is_whitespace() {
            w_end -= 1;
        }
    }
    (w_start, w_end)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chars(s: &str) -> Vec<char> {
        s.chars().collect()
    }

    fn word(s: &str) -> Term {
        Term::Word(s.into())
    }

    #[test]
    fn umlaut_treffer_mit_positionen() {
        let text = chars("Der Schüler ging zur Bücherei. Müde Füße trugen ihn nach Hause.");
        let found = find_snippets(&text, &[word("bücherei")], false);
        assert_eq!(found.len(), 1);
        let s = &found[0];
        let hit: String = text[s.chapter_start..s.chapter_end].iter().collect();
        assert_eq!(hit, "Bücherei");
        let (ms, me) = s.marks[0];
        let marked: String = s.text.chars().skip(ms).take(me - ms).collect();
        assert_eq!(marked, "Bücherei");
    }

    #[test]
    fn praefix_und_phrase() {
        let text = chars("Am Abend ging der Herr der Ringe zu Ende, und die Ringgeister schwiegen.");
        let f = find_snippets(&text, &[Term::Phrase(vec!["herr".into(), "der".into(), "ringe".into()])], false);
        assert_eq!(f.len(), 1);
        let p = find_snippets(&text, &[word("ring")], true);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].marks.len(), 2);
        assert!(find_snippets(&text, &[word("ring")], false).is_empty());
    }

    #[test]
    fn alle_begriffe_muessen_vorkommen() {
        let text = chars("Apfel und Birne.");
        assert!(find_snippets(&text, &[word("apfel"), word("kirsche")], false).is_empty());
        assert_eq!(find_snippets(&text, &[word("apfel"), word("birne")], false).len(), 1);
    }

    #[test]
    fn hoechstens_drei_stellen_und_ausschnitt_gekuerzt() {
        let filler = "lorem ipsum dolor sit amet ".repeat(40);
        let text = chars(&format!("{filler}ZIEL {filler}ZIEL {filler}ZIEL {filler}ZIEL {filler}"));
        let found = find_snippets(&text, &[word("ziel")], false);
        assert_eq!(found.len(), MAX_SNIPPETS_PER_CHAPTER);
        assert!(found[0].text.starts_with('…'));
        for s in &found {
            for (a, b) in &s.marks {
                let marked: String = s.text.chars().skip(*a).take(b - a).collect();
                assert_eq!(marked.to_lowercase(), "ziel");
            }
        }
    }

    #[test]
    fn leerer_text_und_sonderzeichen() {
        assert!(find_snippets(&[], &[word("abc")], false).is_empty());
        let text = chars("<&> \"quote\" (x)");
        assert!(find_snippets(&text, &[word("quote")], false).len() == 1);
    }
}
