use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso},
};

use super::*;

// ─── KOREADER HIGHLIGHT SYNC & FILE IMPORT (.json / .lua) ───

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct KoreaderHighlightInput {
    pub text: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub chapter: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_string_or_num")]
    pub page: Option<String>,
    #[serde(default)]
    pub pos0: Option<String>,
    #[serde(default, deserialize_with = "deserialize_opt_string_or_num")]
    pub datetime: Option<String>,
    #[serde(default)]
    pub external_id: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct KoreaderHighlightsReport {
    pub ok: bool,
    pub book_id: Option<String>,
    pub imported: usize,
    pub updated: usize,
    pub skipped: usize,
    pub unmatched: bool,
    /// Das Buch fehlte und wurde ohne Datei angelegt.
    pub created: bool,
    /// Version des Plugins, das dieser Server ausliefert.
    pub plugin_version: &'static str,
}

fn format_koreader_page_ref(chapter: Option<&str>, page: Option<&str>) -> Option<String> {
    let ch = chapter.map(str::trim).filter(|s| !s.is_empty());
    let pg = page.map(str::trim).filter(|s| !s.is_empty()).map(|p| {
        let low = p.to_lowercase();
        if low.starts_with("s.") || low.starts_with("p.") || low.starts_with("pos.") {
            p.to_string()
        } else {
            format!("S. {p}")
        }
    });
    let combined = match (ch, pg) {
        (Some(c), Some(p)) => format!("{c} · {p}"),
        (Some(c), None) => c.to_string(),
        (None, Some(p)) => p,
        (None, None) => return None,
    };
    Some(combined.chars().take(64).collect())
}

fn normalize_koreader_datetime(raw: Option<&str>) -> String {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return now_iso();
    };
    if let Ok(ts) = s.parse::<i64>() {
        if let Some(dt) = chrono::DateTime::from_timestamp(ts, 0) {
            return dt.to_rfc3339();
        }
    }
    if s.len() == 19 && s.as_bytes().get(10) == Some(&b' ') {
        return format!("{}T{}Z", &s[..10], &s[11..]);
    }
    if s.contains('T') {
        return s.to_string();
    }
    now_iso()
}

fn split_authors_str(raw: Option<&str>) -> Vec<String> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    s.split(['\n', ';'])
        .flat_map(|part| {
            if part.contains(" & ") {
                part.split(" & ").collect::<Vec<_>>()
            } else {
                vec![part]
            }
        })
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .map(ToString::to_string)
        .collect()
}

async fn find_book_for_koreader(
    db: &SqlitePool,
    user_id: i64,
    document: &str,
    title: Option<&str>,
    authors: Option<&str>,
) -> AppResult<Option<String>> {
    let doc = document.trim().to_ascii_lowercase();
    if !doc.is_empty() {
        let by_hash: Option<String> = sqlx::query_scalar(
            "SELECT b.id FROM book_file_hashes h
             JOIN book_files f ON f.id = h.book_file_id
             JOIN books b ON b.id = f.book_id
             WHERE LOWER(h.koreader_hash) = ? AND b.added_by = ?
             LIMIT 1",
        )
        .bind(&doc)
        .bind(user_id)
        .fetch_optional(db)
        .await?;
        if by_hash.is_some() {
            return Ok(by_hash);
        }
    }

    let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let tkey = norm_match_key(t);
    if tkey.is_empty() {
        return Ok(None);
    }
    let akey = authors.map(norm_match_key).filter(|s| !s.is_empty());

    let own_books: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id, title, authors FROM books WHERE added_by = ?")
            .bind(user_id)
            .fetch_all(db)
            .await?;

    let mut exact: Vec<(String, String)> = Vec::new();
    let mut fuzzy: Option<String> = None;
    for (id, btitle, bauthors) in own_books {
        let bkey = norm_match_key(&btitle);
        if bkey == tkey {
            exact.push((id, bauthors));
        } else if fuzzy.is_none()
            && tkey.len() >= 4
            && bkey.len() >= 4
            && (bkey.contains(&tkey) || tkey.contains(&bkey))
        {
            fuzzy = Some(id);
        }
    }

    if !exact.is_empty() {
        if let Some(ref ak) = akey {
            if let Some((id, _)) = exact.iter().find(|(_, ba)| {
                let bak = norm_match_key(ba);
                !bak.is_empty() && (bak.contains(ak) || ak.contains(&bak))
            }) {
                return Ok(Some(id.clone()));
            }
        }
        return Ok(Some(exact[0].0.clone()));
    }

    Ok(fuzzy)
}

pub async fn sync_koreader_highlights(
    db: &SqlitePool,
    user_id: i64,
    document: &str,
    title: Option<&str>,
    authors: Option<&str>,
    highlights: &[KoreaderHighlightInput],
) -> AppResult<KoreaderHighlightsReport> {
    let mut book_id = find_book_for_koreader(db, user_id, document, title, authors).await?;
    let created = book_id.is_none();
    if created {
        if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
            let input = crate::books::BookInput {
                title: t.to_string(),
                authors: split_authors_str(authors),
                ..Default::default()
            }
            .normalized()?;
            let mut tx = crate::util::begin_write(db).await?;
            let created_id = crate::books::insert(&mut tx, &input, user_id).await?;
            tx.commit().await?;
            book_id = Some(created_id);
        } else {
            return Ok(KoreaderHighlightsReport {
                ok: true,
                book_id: None,
                imported: 0,
                updated: 0,
                skipped: highlights.len(),
                unmatched: true,
                created: false,
                plugin_version: crate::koreader_plugin::version(),
            });
        }
    }
    let book_id = book_id.unwrap();

    #[derive(FromRow)]
    struct ExistingQuote {
        id: String,
        quote_text: String,
        page_ref: Option<String>,
        note: Option<String>,
        external_id: Option<String>,
    }

    let existing: Vec<ExistingQuote> = sqlx::query_as(
        "SELECT id, quote_text, page_ref, note, external_id
         FROM book_quotes
         WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(&book_id)
    .fetch_all(db)
    .await?;

    let mut by_ext: HashMap<String, usize> = HashMap::new();
    let mut by_text: HashMap<String, usize> = HashMap::new();
    let mut records: Vec<(String, String, Option<String>, Option<String>, Option<String>)> =
        Vec::with_capacity(existing.len());
    for row in existing {
        let idx = records.len();
        if let Some(ref ext) = row.external_id {
            if !ext.trim().is_empty() {
                by_ext.insert(ext.trim().to_string(), idx);
            }
        }
        let tk = norm_match_key(&row.quote_text);
        if !tk.is_empty() {
            by_text.entry(tk).or_insert(idx);
        }
        records.push((row.id, row.quote_text, row.page_ref, row.note, row.external_id));
    }

    let mut imported = 0usize;
    let mut updated = 0usize;
    let mut skipped = 0usize;

    let mut tx = crate::util::begin_write(db).await?;
    for h in highlights {
        let trimmed = h.text.trim();
        if trimmed.is_empty() {
            skipped += 1;
            continue;
        }
        let text: String = trimmed.chars().take(4000).collect();
        let tkey = norm_match_key(&text);
        let page_ref = format_koreader_page_ref(h.chapter.as_deref(), h.page.as_deref());
        let note = clean(h.note.clone()).map(|s| s.chars().take(1500).collect::<String>());
        let ext_id = clean(h.external_id.clone()).map(|s| s.chars().take(128).collect::<String>());
        let rating = validate_rating(h.rating)?;

        let matched_idx = ext_id
            .as_ref()
            .and_then(|e| by_ext.get(e).copied())
            .or_else(|| by_text.get(&tkey).copied());

        if let Some(idx) = matched_idx {
            let (ref qid, ref cur_text, ref cur_page, ref cur_note, ref cur_ext) = records[idx];
            let next_page = page_ref.clone().or_else(|| cur_page.clone());
            // Eine Notiz aus dem Import ersetzt nur, wenn er eine hat; sonst bleibt die vorhandene
            // (z. B. aus dem Reader) erhalten.
            let next_note = note.clone().or_else(|| cur_note.clone());
            let changed = cur_note != &next_note
                || cur_page != &next_page
                || (cur_ext.is_some() && cur_text != &text);
            if changed {
                sqlx::query(
                    "UPDATE book_quotes
                     SET quote_text = ?, page_ref = ?, note = ?,
                         external_id = COALESCE(external_id, ?),
                         source = COALESCE(source, 'koreader')
                     WHERE id = ? AND user_id = ?",
                )
                .bind(&text)
                .bind(&next_page)
                .bind(&next_note)
                .bind(&ext_id)
                .bind(qid)
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
                records[idx].1 = text;
                records[idx].2 = next_page;
                records[idx].3 = next_note;
                if records[idx].4.is_none() {
                    records[idx].4 = ext_id;
                }
                updated += 1;
            } else {
                skipped += 1;
            }
            continue;
        }

        let qid = new_id();
        let created_at = normalize_koreader_datetime(h.datetime.as_deref());
        sqlx::query(
            "INSERT INTO book_quotes
             (id, user_id, book_id, quote_text, page_ref, note, is_favorite, is_shared, rating, source, external_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 'koreader', ?, ?)",
        )
        .bind(&qid)
        .bind(user_id)
        .bind(&book_id)
        .bind(&text)
        .bind(&page_ref)
        .bind(&note)
        .bind(rating)
        .bind(&ext_id)
        .bind(&created_at)
        .execute(&mut *tx)
        .await?;

        let idx = records.len();
        if let Some(ref e) = ext_id {
            by_ext.insert(e.clone(), idx);
        }
        if !tkey.is_empty() {
            by_text.entry(tkey).or_insert(idx);
        }
        records.push((qid, text, page_ref, note, ext_id));
        if let Some(category) = h.category.clone() {
            set_quote_categories(&mut tx, user_id, &records[idx].0, vec![category]).await?;
        }
        imported += 1;
    }
    tx.commit().await?;

    Ok(KoreaderHighlightsReport {
        ok: true,
        book_id: Some(book_id),
        imported,
        updated,
        skipped,
        unmatched: false,
        created,
        plugin_version: crate::koreader_plugin::version(),
    })
}

fn json_val_to_opt_str(v: Option<&serde_json::Value>) -> Option<String> {
    match v {
        Some(serde_json::Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() { None } else { Some(t.to_string()) }
        }
        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn parse_koreader_json_entry(v: &serde_json::Value) -> Option<KoreaderHighlightInput> {
    let obj = v.as_object()?;
    let text = obj.get("text").and_then(|x| x.as_str())?.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let note = json_val_to_opt_str(obj.get("note"));
    let chapter = json_val_to_opt_str(obj.get("chapter"));
    let page = json_val_to_opt_str(obj.get("page").or_else(|| obj.get("pageno")));
    let pos0 = obj.get("pos0").map(|p| match p {
        serde_json::Value::String(s) => s.clone(),
        other => other.to_string(),
    });
    let datetime = json_val_to_opt_str(obj.get("datetime").or_else(|| obj.get("time")));
    let external_id = json_val_to_opt_str(obj.get("external_id"));
    let category = json_val_to_opt_str(obj.get("category"));
    let rating = obj.get("rating").and_then(|x| x.as_i64());
    Some(KoreaderHighlightInput {
        text,
        note,
        chapter,
        page,
        pos0,
        datetime,
        external_id,
        category,
        rating,
    })
}

fn parse_koreader_json_doc(obj: &serde_json::Map<String, serde_json::Value>) -> (Option<String>, Option<String>, Vec<KoreaderHighlightInput>) {
    let title = json_val_to_opt_str(obj.get("title"));
    let author = json_val_to_opt_str(obj.get("author").or_else(|| obj.get("authors")));
    let list = obj
        .get("entries")
        .or_else(|| obj.get("annotations"))
        .or_else(|| obj.get("highlights"))
        .and_then(|v| v.as_array());
    let items = list
        .map(|arr| arr.iter().filter_map(parse_koreader_json_entry).collect())
        .unwrap_or_default();
    (title, author, items)
}

fn parse_koreader_json_docs(raw: &str) -> AppResult<Vec<(Option<String>, Option<String>, Vec<KoreaderHighlightInput>)>> {
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    let val: serde_json::Value = serde_json::from_str(cleaned)
        .map_err(|e| AppError::bad(format!("Ungültiges KOReader-JSON: {e}")))?;

    if let Some(arr) = val.as_array() {
        let is_doc_list = arr.iter().any(|item| {
            item.as_object()
                .is_some_and(|o| o.contains_key("entries") || o.contains_key("annotations") || o.contains_key("highlights"))
        });
        if is_doc_list {
            let docs = arr
                .iter()
                .filter_map(|item| item.as_object().map(parse_koreader_json_doc))
                .collect();
            return Ok(docs);
        }
        let items: Vec<KoreaderHighlightInput> = arr.iter().filter_map(parse_koreader_json_entry).collect();
        return Ok(vec![(None, None, items)]);
    }

    if let Some(obj) = val.as_object() {
        if let Some(docs_arr) = obj.get("documents").and_then(|d| d.as_array()) {
            let docs = docs_arr
                .iter()
                .filter_map(|item| item.as_object().map(parse_koreader_json_doc))
                .collect();
            return Ok(docs);
        }
        return Ok(vec![parse_koreader_json_doc(obj)]);
    }

    Err(AppError::bad("Unbekanntes KOReader-JSON-Format."))
}

pub fn parse_koreader_json(raw: &str) -> AppResult<(Option<String>, Option<String>, Vec<KoreaderHighlightInput>)> {
    let docs = parse_koreader_json_docs(raw)?;
    if docs.is_empty() {
        return Ok((None, None, Vec::new()));
    }
    if docs.len() == 1 {
        return Ok(docs.into_iter().next().unwrap());
    }
    let first_title = docs[0].0.clone();
    let first_author = docs[0].1.clone();
    let all: Vec<KoreaderHighlightInput> = docs.into_iter().flat_map(|(_, _, items)| items).collect();
    Ok((first_title, first_author, all))
}

pub async fn import_koreader_file(
    db: &SqlitePool,
    user_id: i64,
    filename: &str,
    raw: &str,
    create_missing: bool,
) -> AppResult<ClippingsImportReport> {
    let lower_name = filename.trim().to_ascii_lowercase();
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
    let is_lua = lower_name.ends_with(".lua")
        || (!lower_name.ends_with(".json")
            && !trimmed.starts_with('{')
            && !trimmed.starts_with('['));

    let docs = if is_lua {
        vec![parse_koreader_lua_sdr(raw)]
    } else {
        parse_koreader_json_docs(raw)?
    };

    let fallback_title = std::path::Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.trim_start_matches("metadata.").trim())
        .filter(|s| !s.is_empty() && *s != "metadata" && *s != "highlights")
        .map(ToString::to_string);

    let mut parsed = 0usize;
    let mut imported = 0usize;
    let mut skipped_duplicates = 0usize;
    let mut created_books = 0usize;
    let mut unmatched_set: HashSet<String> = HashSet::new();

    for (doc_title, doc_author, highlights) in docs {
        parsed += highlights.len();
        if highlights.is_empty() {
            continue;
        }
        let eff_title = doc_title.or_else(|| fallback_title.clone());
        let existing_book =
            find_book_for_koreader(db, user_id, "", eff_title.as_deref(), doc_author.as_deref()).await?;

        if existing_book.is_none() && !create_missing {
            unmatched_set.insert(eff_title.unwrap_or_else(|| filename.to_string()));
            continue;
        }
        let will_create = existing_book.is_none() && eff_title.is_some();
        let rep = sync_koreader_highlights(
            db,
            user_id,
            "",
            eff_title.as_deref(),
            doc_author.as_deref(),
            &highlights,
        )
        .await?;
        if rep.unmatched {
            unmatched_set.insert(eff_title.unwrap_or_else(|| filename.to_string()));
        } else {
            if will_create {
                created_books += 1;
            }
            imported += rep.imported;
            skipped_duplicates += rep.skipped;
        }
    }

    let mut unmatched_books: Vec<String> = unmatched_set.into_iter().collect();
    unmatched_books.sort();

    Ok(ClippingsImportReport {
        parsed,
        imported,
        skipped_duplicates,
        created_books,
        unmatched_books,
    })
}
