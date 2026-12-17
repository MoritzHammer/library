use super::*;

// ─── LIGHTWEIGHT LUA TABLE PARSER FOR KOREADER .sdr/metadata.*.lua ───

#[derive(Debug, Clone)]
enum LuaKey {
    Str(String),
    Num(i64),
}

#[derive(Debug, Clone)]
enum LuaVal {
    Str(String),
    Num(f64),
    Bool(bool),
    Nil,
    Table(Vec<(LuaKey, LuaVal)>),
}

impl LuaVal {
    fn as_str(&self) -> Option<&str> {
        match self {
            LuaVal::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }

    fn as_string_or_num(&self) -> Option<String> {
        match self {
            LuaVal::Str(s) => {
                let t = s.trim();
                if t.is_empty() { None } else { Some(t.to_string()) }
            }
            LuaVal::Num(n) => {
                if (n.fract()).abs() < f64::EPSILON {
                    Some(format!("{}", *n as i64))
                } else {
                    Some(n.to_string())
                }
            }
            _ => None,
        }
    }

    fn as_table(&self) -> Option<&[(LuaKey, LuaVal)]> {
        match self {
            LuaVal::Table(t) => Some(t.as_slice()),
            _ => None,
        }
    }

    fn get(&self, key: &str) -> Option<&LuaVal> {
        self.as_table()?.iter().find_map(|(k, v)| match k {
            LuaKey::Str(s) if s == key => Some(v),
            _ => None,
        })
    }
}

struct LuaParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> LuaParser<'a> {
    fn new(src: &'a str) -> Self {
        Self { bytes: src.as_bytes(), pos: 0 }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_ws_and_comments(&mut self) {
        loop {
            while let Some(b) = self.peek() {
                if b.is_ascii_whitespace() {
                    self.pos += 1;
                } else {
                    break;
                }
            }
            if self.bytes[self.pos..].starts_with(b"--") {
                self.pos += 2;
                while let Some(b) = self.peek() {
                    self.pos += 1;
                    if b == b'\n' {
                        break;
                    }
                }
            } else {
                break;
            }
        }
    }

    fn parse_string(&mut self) -> Option<String> {
        let quote = self.peek()?;
        if quote == b'"' || quote == b'\'' {
            self.pos += 1;
            let mut buf = Vec::new();
            while let Some(b) = self.peek() {
                self.pos += 1;
                if b == quote {
                    return Some(String::from_utf8_lossy(&buf).into_owned());
                }
                if b == b'\\' {
                    let esc = self.peek()?;
                    self.pos += 1;
                    match esc {
                        b'n' => buf.push(b'\n'),
                        b'r' => buf.push(b'\r'),
                        b't' => buf.push(b'\t'),
                        b'\\' => buf.push(b'\\'),
                        b'"' => buf.push(b'"'),
                        b'\'' => buf.push(b'\''),
                        b'\n' => buf.push(b'\n'),
                        other => buf.push(other),
                    }
                } else {
                    buf.push(b);
                }
            }
            return Some(String::from_utf8_lossy(&buf).into_owned());
        }
        if self.bytes[self.pos..].starts_with(b"[[") {
            self.pos += 2;
            let start = self.pos;
            while self.pos + 1 < self.bytes.len() {
                if &self.bytes[self.pos..self.pos + 2] == b"]]" {
                    let s = String::from_utf8_lossy(&self.bytes[start..self.pos]).into_owned();
                    self.pos += 2;
                    return Some(s);
                }
                self.pos += 1;
            }
        }
        None
    }

    fn parse_ident(&mut self) -> String {
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b.is_ascii_alphanumeric() || b == b'_' {
                self.pos += 1;
            } else {
                break;
            }
        }
        String::from_utf8_lossy(&self.bytes[start..self.pos]).into_owned()
    }

    fn parse_number(&mut self) -> Option<f64> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        while let Some(b) = self.peek() {
            if b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-') {
                if matches!(b, b'+' | b'-') && self.pos > start {
                    let prev = self.bytes[self.pos - 1];
                    if prev != b'e' && prev != b'E' {
                        break;
                    }
                }
                self.pos += 1;
            } else {
                break;
            }
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
        s.parse::<f64>().ok()
    }

    fn parse_value(&mut self, depth: usize) -> Option<LuaVal> {
        if depth > 24 {
            return None;
        }
        self.skip_ws_and_comments();
        let b = self.peek()?;
        match b {
            b'{' => self.parse_table(depth + 1),
            b'"' | b'\'' => self.parse_string().map(LuaVal::Str),
            b'[' if self.bytes[self.pos..].starts_with(b"[[") => self.parse_string().map(LuaVal::Str),
            b'-' | b'0'..=b'9' => self.parse_number().map(LuaVal::Num),
            _ => {
                let ident = self.parse_ident();
                match ident.as_str() {
                    "true" => Some(LuaVal::Bool(true)),
                    "false" => Some(LuaVal::Bool(false)),
                    "nil" => Some(LuaVal::Nil),
                    _ => None,
                }
            }
        }
    }

    fn parse_table(&mut self, depth: usize) -> Option<LuaVal> {
        if self.peek() != Some(b'{') {
            return None;
        }
        self.pos += 1;
        let mut entries: Vec<(LuaKey, LuaVal)> = Vec::new();
        let mut array_idx = 1i64;
        loop {
            self.skip_ws_and_comments();
            let Some(b) = self.peek() else {
                break;
            };
            if b == b'}' {
                self.pos += 1;
                break;
            }
            if b == b',' || b == b';' {
                self.pos += 1;
                continue;
            }
            if b == b'[' && !self.bytes[self.pos..].starts_with(b"[[") {
                self.pos += 1;
                self.skip_ws_and_comments();
                let key = match self.peek() {
                    Some(b'"' | b'\'') => LuaKey::Str(self.parse_string()?),
                    _ => LuaKey::Num(self.parse_number()? as i64),
                };
                self.skip_ws_and_comments();
                if self.peek() == Some(b']') {
                    self.pos += 1;
                }
                self.skip_ws_and_comments();
                if self.peek() == Some(b'=') {
                    self.pos += 1;
                }
                let val = self.parse_value(depth)?;
                entries.push((key, val));
            } else {
                let saved = self.pos;
                let maybe_ident = self.parse_ident();
                self.skip_ws_and_comments();
                if !maybe_ident.is_empty() && self.peek() == Some(b'=') {
                    self.pos += 1;
                    let val = self.parse_value(depth)?;
                    entries.push((LuaKey::Str(maybe_ident), val));
                } else {
                    self.pos = saved;
                    let val = self.parse_value(depth)?;
                    entries.push((LuaKey::Num(array_idx), val));
                    array_idx += 1;
                }
            }
            self.skip_ws_and_comments();
            if matches!(self.peek(), Some(b',' | b';')) {
                self.pos += 1;
            }
        }
        Some(LuaVal::Table(entries))
    }
}

fn lua_entry_to_highlight(entry: &LuaVal, fallback_page: Option<String>) -> Option<KoreaderHighlightInput> {
    let text = entry.get("text")?.as_str()?.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let note = entry.get("note").and_then(|v| v.as_string_or_num());
    let chapter = entry.get("chapter").and_then(|v| v.as_string_or_num());
    let page = entry
        .get("pageno")
        .or_else(|| entry.get("page"))
        .and_then(|v| v.as_string_or_num())
        .or(fallback_page);
    let pos0 = entry.get("pos0").and_then(|v| v.as_string_or_num());
    let datetime = entry.get("datetime").and_then(|v| v.as_string_or_num());
    Some(KoreaderHighlightInput {
        text,
        note,
        chapter,
        page,
        pos0,
        datetime,
        external_id: None,
        category: None,
        rating: None,
    })
}

pub fn parse_koreader_lua_sdr(raw: &str) -> (Option<String>, Option<String>, Vec<KoreaderHighlightInput>) {
    let cleaned = raw.trim_start_matches('\u{feff}');
    let Some(brace_pos) = cleaned.find('{') else {
        return (None, None, Vec::new());
    };
    let mut parser = LuaParser::new(&cleaned[brace_pos..]);
    let Some(root) = parser.parse_value(0) else {
        return (None, None, Vec::new());
    };

    let doc_props = root.get("doc_props");
    let title = doc_props
        .and_then(|p| p.get("title").or_else(|| p.get("display_title")))
        .and_then(|v| v.as_string_or_num());
    let authors = doc_props
        .and_then(|p| p.get("authors").or_else(|| p.get("author")))
        .and_then(|v| v.as_string_or_num());

    let mut out = Vec::new();
    if let Some(anns) = root.get("annotations").and_then(|v| v.as_table()) {
        for (_, item) in anns {
            if let Some(h) = lua_entry_to_highlight(item, None) {
                out.push(h);
            }
        }
    }
    if out.is_empty() {
        if let Some(hl_pages) = root.get("highlight").and_then(|v| v.as_table()) {
            for (page_key, page_entries) in hl_pages {
                let page_str = match page_key {
                    LuaKey::Num(n) => Some(n.to_string()),
                    LuaKey::Str(s) => Some(s.clone()),
                };
                if let Some(entries) = page_entries.as_table() {
                    for (_, item) in entries {
                        if let Some(h) = lua_entry_to_highlight(item, page_str.clone()) {
                            out.push(h);
                        }
                    }
                }
            }
        }
    }

    (title, authors, out)
}
