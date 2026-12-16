//! Minimaler QR-Code-Encoder ohne Abhängigkeiten (T69).
//!
//! Umfang: Byte-Modus, Fehlerkorrektur M, Versionen 1 bis 10, alle acht Masken mit Strafpunkt-Auswahl,
//! Format- und Versionsinformationen. Ausgabe als Inline-SVG mit weißem Ruherand.

use std::fmt::Write;

/// Maximale Byte-Kapazität bei Fehlerkorrektur M für Version 1 bis 10.
const CAPACITY_M: [usize; 10] = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213];

/// Blockaufbau für Fehlerkorrektur M je Version:
/// (EC-Codewords je Block, Blöcke Gruppe 1, Datencodewords je Block Gruppe 1, Blöcke Gruppe 2, Datencodewords Gruppe 2).
const BLOCKS_M: [(usize, usize, usize, usize, usize); 10] = [
    (10, 1, 16, 0, 0),
    (16, 1, 28, 0, 0),
    (26, 1, 44, 0, 0),
    (18, 2, 32, 0, 0),
    (24, 2, 43, 0, 0),
    (16, 4, 27, 0, 0),
    (18, 4, 31, 0, 0),
    (22, 2, 38, 2, 39),
    (22, 3, 36, 2, 37),
    (26, 4, 43, 1, 44),
];

/// Lage der Ausrichtungsmuster für Version 2 bis 10 (Index = Version - 2).
const ALIGNMENT: [&[usize]; 9] = [
    &[6, 18],
    &[6, 22],
    &[6, 26],
    &[6, 30],
    &[6, 34],
    &[6, 22, 38],
    &[6, 24, 42],
    &[6, 26, 46],
    &[6, 28, 50],
];

/// Fertige Modulmatrix (zeilenweise, `true` = dunkel).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QrCode {
    pub version: usize,
    pub size: usize,
    pub modules: Vec<bool>,
}

impl QrCode {
    pub fn get(&self, row: usize, col: usize) -> bool {
        self.modules[row * self.size + col]
    }
}

/// Kodiert Bytes (UTF-8-Text) als QR-Code. Fehler, wenn der Text nicht in Version 10 passt.
pub fn encode(data: &[u8]) -> Result<QrCode, String> {
    let version = (1..=10)
        .find(|&v| data.len() <= CAPACITY_M[v - 1])
        .ok_or_else(|| "Der Text ist zu lang für einen QR-Code.".to_string())?;
    let codewords = build_codewords(data, version);
    let size = 17 + 4 * version;

    let mut best: Option<(usize, Grid)> = None;
    for mask in 0..8 {
        let mut grid = Grid::new(version, size);
        grid.place_data(&codewords);
        grid.apply_mask(mask);
        grid.draw_format(mask);
        let penalty = grid.penalty();
        if best.as_ref().map_or(true, |(p, _)| penalty < *p) {
            best = Some((penalty, grid));
        }
    }
    let (_, grid) = best.ok_or_else(|| "Keine Maske gefunden.".to_string())?;
    Ok(QrCode {
        version,
        size,
        modules: grid.modules,
    })
}

/// Inline-SVG mit weißem Ruherand (4 Module), auch für den Nachtmodus gedacht.
pub fn to_svg(qr: &QrCode, aria_label: &str) -> String {
    let n = qr.size + 8;
    let mut path = String::new();
    for row in 0..qr.size {
        let mut col = 0;
        while col < qr.size {
            if qr.get(row, col) {
                let start = col;
                while col < qr.size && qr.get(row, col) {
                    col += 1;
                }
                let _ = write!(path, "M{} {}h{}v1h-{}z", start + 4, row + 4, col - start, col - start);
            } else {
                col += 1;
            }
        }
    }
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {n} {n}\" role=\"img\" aria-label=\"{}\" shape-rendering=\"crispEdges\"><rect width=\"{n}\" height=\"{n}\" fill=\"#fff\"/><path fill=\"#000\" d=\"{path}\"/></svg>",
        escape_attr(aria_label)
    )
}

fn escape_attr(raw: &str) -> String {
    raw.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

// ─── DATENCODIERUNG ───

fn build_codewords(data: &[u8], version: usize) -> Vec<u8> {
    let (ec, g1n, g1d, g2n, g2d) = BLOCKS_M[version - 1];
    let total_data = g1n * g1d + g2n * g2d;
    let count_bits = if version <= 9 { 8 } else { 16 };

    let mut bits: Vec<bool> = Vec::new();
    push_bits(&mut bits, 0b0100, 4);
    push_bits(&mut bits, data.len(), count_bits);
    for &b in data {
        push_bits(&mut bits, b as usize, 8);
    }
    let capacity_bits = total_data * 8;
    let terminator = (capacity_bits - bits.len().min(capacity_bits)).min(4);
    push_bits(&mut bits, 0, terminator);
    while bits.len() % 8 != 0 {
        bits.push(false);
    }
    let mut bytes: Vec<u8> = bits
        .chunks(8)
        .map(|c| c.iter().fold(0u8, |acc, &b| (acc << 1) | b as u8))
        .collect();
    let mut pad = [0xEC_u8, 0x11].into_iter().cycle();
    while bytes.len() < total_data {
        bytes.push(pad.next().unwrap_or(0));
    }

    // Blöcke bilden, Fehlerkorrektur berechnen, verschachteln.
    let gen = rs_generator(ec);
    let mut blocks: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    let mut offset = 0;
    for (count, len) in [(g1n, g1d), (g2n, g2d)] {
        for _ in 0..count {
            let d = bytes[offset..offset + len].to_vec();
            offset += len;
            let e = rs_remainder(&d, &gen);
            blocks.push((d, e));
        }
    }
    let max_data = blocks.iter().map(|(d, _)| d.len()).max().unwrap_or(0);
    let mut out = Vec::with_capacity(total_data + ec * blocks.len());
    for i in 0..max_data {
        for (d, _) in &blocks {
            if i < d.len() {
                out.push(d[i]);
            }
        }
    }
    for i in 0..ec {
        for (_, e) in &blocks {
            out.push(e[i]);
        }
    }
    out
}

fn push_bits(out: &mut Vec<bool>, value: usize, count: usize) {
    for i in (0..count).rev() {
        out.push((value >> i) & 1 == 1);
    }
}

// ─── REED-SOLOMON über GF(256), Primitivpolynom 0x11D ───

fn gf_tables() -> ([u8; 512], [u8; 256]) {
    let mut exp = [0u8; 512];
    let mut log = [0u8; 256];
    let mut x: u16 = 1;
    for i in 0..255 {
        exp[i] = x as u8;
        log[x as usize] = i as u8;
        x <<= 1;
        if x & 0x100 != 0 {
            x ^= 0x11D;
        }
    }
    for i in 255..512 {
        exp[i] = exp[i - 255];
    }
    (exp, log)
}

fn gf_mul(a: u8, b: u8, exp: &[u8; 512], log: &[u8; 256]) -> u8 {
    if a == 0 || b == 0 {
        0
    } else {
        exp[log[a as usize] as usize + log[b as usize] as usize]
    }
}

/// Generatorpolynom mit `degree` Fehlerkorrekturstellen, ohne führende 1 (wie in der Norm).
fn rs_generator(degree: usize) -> Vec<u8> {
    let (exp, log) = gf_tables();
    // Polynom mit führender 1 vom Grad 0, dann Faktoren (x - alpha^i) für i in 0..degree.
    let mut g: Vec<u8> = vec![1];
    for i in 0..degree {
        let root = exp[i];
        let mut next = vec![0u8; g.len() + 1];
        for (j, &c) in g.iter().enumerate() {
            next[j] ^= c;
            next[j + 1] ^= gf_mul(c, root, &exp, &log);
        }
        g = next;
    }
    g.remove(0);
    g
}

fn rs_remainder(data: &[u8], gen: &[u8]) -> Vec<u8> {
    let (exp, log) = gf_tables();
    let mut rem = vec![0u8; gen.len()];
    for &b in data {
        let factor = b ^ rem[0];
        rem.remove(0);
        rem.push(0);
        for (i, &g) in gen.iter().enumerate() {
            rem[i] ^= gf_mul(g, factor, &exp, &log);
        }
    }
    rem
}

// ─── MATRIX ───

#[derive(Clone)]
struct Grid {
    version: usize,
    size: usize,
    modules: Vec<bool>,
    function: Vec<bool>,
}

impl Grid {
    fn new(version: usize, size: usize) -> Self {
        let mut g = Grid {
            version,
            size,
            modules: vec![false; size * size],
            function: vec![false; size * size],
        };
        g.draw_function_patterns();
        g
    }

    fn set(&mut self, row: usize, col: usize, dark: bool) {
        let idx = row * self.size + col;
        self.modules[idx] = dark;
        self.function[idx] = true;
    }

    fn draw_function_patterns(&mut self) {
        let n = self.size;
        // Timing-Muster.
        for i in 0..n {
            self.set(6, i, i % 2 == 0);
            self.set(i, 6, i % 2 == 0);
        }
        // Positionsmarkierungen mit Trennlinie.
        for (row, col) in [(3, 3), (3, n - 4), (n - 4, 3)] {
            for dy in -4i32..=4 {
                for dx in -4i32..=4 {
                    let r = row as i32 + dy;
                    let c = col as i32 + dx;
                    if r < 0 || c < 0 || r >= n as i32 || c >= n as i32 {
                        continue;
                    }
                    let dist = dx.abs().max(dy.abs());
                    self.set(r as usize, c as usize, dist != 2 && dist != 4);
                }
            }
        }
        // Ausrichtungsmuster.
        if self.version >= 2 {
            let pos = ALIGNMENT[self.version - 2];
            for &row in pos {
                for &col in pos {
                    // Die drei Ecken mit Positionsmarkierungen auslassen.
                    if (row == 6 && col == 6) || (row == 6 && col == n - 7) || (row == n - 7 && col == 6) {
                        continue;
                    }
                    for dy in -2i32..=2 {
                        for dx in -2i32..=2 {
                            let dark = dx.abs().max(dy.abs()) != 1;
                            self.set((row as i32 + dy) as usize, (col as i32 + dx) as usize, dark);
                        }
                    }
                }
            }
        }
        // Reservierte Bereiche für Format- und Versionsinformation.
        self.draw_format(0);
        if self.version >= 7 {
            let rem = (self.version as u32) << 12;
            let mut r = self.version as u32;
            for _ in 0..12 {
                r = (r << 1) ^ ((r >> 11) * 0x1F25);
            }
            let bits = rem | r;
            for i in 0..18 {
                let bit = (bits >> i) & 1 == 1;
                let a = n - 11 + i % 3;
                let b = i / 3;
                self.set(b, a, bit);
                self.set(a, b, bit);
            }
        }
        // Dunkles Modul.
        self.set(n - 8, 8, true);
    }

    /// Format für Fehlerkorrektur M (Bits 00) und die gegebene Maske, zweifach platziert.
    fn draw_format(&mut self, mask: usize) {
        let bits = format_bits(mask);
        let n = self.size;
        let bit = |i: usize| (bits >> i) & 1 == 1;
        for i in 0..=5 {
            self.set(i, 8, bit(i));
        }
        self.set(7, 8, bit(6));
        self.set(8, 8, bit(7));
        self.set(8, 7, bit(8));
        for i in 9..15 {
            self.set(8, 14 - i, bit(i));
        }
        for i in 0..8 {
            self.set(8, n - 1 - i, bit(i));
        }
        for i in 8..15 {
            self.set(n - 15 + i, 8, bit(i));
        }
    }

    fn place_data(&mut self, codewords: &[u8]) {
        let n = self.size as i32;
        let total_bits = codewords.len() * 8;
        let mut i = 0usize;
        let mut right = n - 1;
        while right >= 1 {
            if right == 6 {
                right = 5;
            }
            for vert in 0..n {
                for j in 0..2 {
                    let x = (right - j) as usize;
                    let upward = ((right + 1) & 2) == 0;
                    let y = (if upward { n - 1 - vert } else { vert }) as usize;
                    let idx = y * self.size + x;
                    if !self.function[idx] && i < total_bits {
                        self.modules[idx] = (codewords[i >> 3] >> (7 - (i & 7))) & 1 == 1;
                        i += 1;
                    }
                }
            }
            right -= 2;
        }
    }

    fn apply_mask(&mut self, mask: usize) {
        for row in 0..self.size {
            for col in 0..self.size {
                let idx = row * self.size + col;
                if self.function[idx] {
                    continue;
                }
                if mask_bit(mask, col, row) {
                    self.modules[idx] = !self.modules[idx];
                }
            }
        }
    }

    /// Strafpunkte nach Norm (Läufe, 2x2-Blöcke, Finder-ähnliche Muster, Dunkelanteil).
    fn penalty(&self) -> usize {
        let n = self.size;
        let m = |r: usize, c: usize| self.modules[r * n + c];
        let mut penalty = 0usize;

        // N1 und N3 in Zeilen und Spalten.
        for line in 0..n {
            for vertical in [false, true] {
                let at = |k: usize| if vertical { m(k, line) } else { m(line, k) };
                let mut run = 1;
                for k in 1..n {
                    if at(k) == at(k - 1) {
                        run += 1;
                    } else {
                        if run >= 5 {
                            penalty += run - 2;
                        }
                        run = 1;
                    }
                }
                if run >= 5 {
                    penalty += run - 2;
                }
                let bits: Vec<bool> = (0..n).map(at).collect();
                penalty += 40 * finder_like_count(&bits);
            }
        }

        // N2: 2x2-Blöcke gleicher Farbe.
        for r in 0..n - 1 {
            for c in 0..n - 1 {
                let v = m(r, c);
                if v == m(r, c + 1) && v == m(r + 1, c) && v == m(r + 1, c + 1) {
                    penalty += 3;
                }
            }
        }

        // N4: Dunkelanteil.
        let dark = self.modules.iter().filter(|&&d| d).count() as i64;
        let total = (n * n) as i64;
        let percent = dark * 100 / total;
        penalty += 10 * ((percent - 50).abs() / 5) as usize;
        penalty
    }
}

/// Zählt Vorkommen von 1:1:3:1:1 mit je vier hellen Modulen daneben.
fn finder_like_count(bits: &[bool]) -> usize {
    const A: [bool; 11] = [true, false, true, true, true, false, true, false, false, false, false];
    const B: [bool; 11] = [false, false, false, false, true, false, true, true, true, false, true];
    if bits.len() < 11 {
        return 0;
    }
    (0..=bits.len() - 11)
        .filter(|&x| bits[x..x + 11] == A || bits[x..x + 11] == B)
        .count()
}

fn mask_bit(mask: usize, x: usize, y: usize) -> bool {
    match mask {
        0 => (x + y) % 2 == 0,
        1 => y % 2 == 0,
        2 => x % 3 == 0,
        3 => (x + y) % 3 == 0,
        4 => (x / 3 + y / 2) % 2 == 0,
        5 => (x * y) % 2 + (x * y) % 3 == 0,
        6 => ((x * y) % 2 + (x * y) % 3) % 2 == 0,
        _ => ((x + y) % 2 + (x * y) % 3) % 2 == 0,
    }
}

/// 15 Formatbits: Fehlerkorrektur M (00), Maske (3 Bit), BCH-Schutz, XOR-Maske 0x5412.
pub fn format_bits(mask: usize) -> u32 {
    let data = (mask as u32) & 0x7; // Fehlerkorrektur M = 00
    let mut rem = data;
    for _ in 0..10 {
        rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    }
    ((data << 10) | rem) ^ 0x5412
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_bits_match_the_standard_table() {
        // Fehlerkorrektur M, Maske 0 laut Norm: 101010000010010 (= 0x5412).
        assert_eq!(format_bits(0), 0x5412);
        // Vor der XOR-Maske ist jede Formatinformation durch das Generatorpolynom 0x537 teilbar.
        for mask in 0..8 {
            let mut r = format_bits(mask) ^ 0x5412;
            for bit in (10..15).rev() {
                if (r >> bit) & 1 == 1 {
                    r ^= 0x537 << (bit - 10);
                }
            }
            assert_eq!(r, 0, "Maske {mask}");
        }
    }

    #[test]
    fn capacity_selects_smallest_version() {
        assert_eq!(encode(&vec![b'a'; 14]).unwrap().version, 1);
        assert_eq!(encode(&vec![b'a'; 15]).unwrap().version, 2);
        assert_eq!(encode(&vec![b'a'; 213]).unwrap().version, 10);
        assert!(encode(&vec![b'a'; 214]).is_err());
    }

    #[test]
    fn matrix_has_finder_patterns_and_expected_size() {
        let qr = encode(b"https://example.org/s/abcdEFGH").unwrap();
        assert_eq!(qr.size, 17 + 4 * qr.version);
        assert_eq!(qr.modules.len(), qr.size * qr.size);
        let n = qr.size;
        // Ecken der Positionsmarkierungen: äußerer Ring dunkel, Trennlinie hell, Kern dunkel.
        for (r, c) in [(0, 0), (0, n - 7), (n - 7, 0)] {
            assert!(qr.get(r, c));
            assert!(!qr.get(r + 1, c + 1));
            assert!(qr.get(r + 3, c + 3));
        }
        assert!(qr.get(n - 8, 8), "dunkles Modul");
    }

    #[test]
    fn version_information_for_version_seven() {
        // Versionsinformation Version 7 laut Norm: 000111 110010 010100.
        let mut rem = 7u32 << 12;
        let mut r = 7u32;
        for _ in 0..12 {
            r = (r << 1) ^ ((r >> 11) * 0x1F25);
        }
        rem |= r;
        assert_eq!(rem, 0x07C94);
    }

    #[test]
    fn svg_contains_quiet_zone_and_label() {
        let qr = encode(b"https://example.org/s/x").unwrap();
        let svg = to_svg(&qr, "QR-Code & Link");
        assert!(svg.starts_with("<svg "));
        assert!(svg.contains(&format!("viewBox=\"0 0 {0} {0}\"", qr.size + 8)));
        assert!(svg.contains("QR-Code &amp; Link"));
        assert!(!svg.contains('\u{2014}'));
    }

    /// Schreibt Testmatrizen als PBM-Dateien nach `QR_DUMP_DIR` (nur für die externe Decoder-Prüfung).
    #[test]
    #[ignore]
    fn dump_matrices_for_external_decoding() {
        let Ok(dir) = std::env::var("QR_DUMP_DIR") else { return };
        // Gesamtlängen, die die Versionen 2, 4, 7 und 10 erzwingen (Präfix 13 Zeichen).
        let urls: Vec<String> = [24usize, 50, 115, 200]
            .iter()
            .map(|&len| format!("https://x.io/{}", "aB3-".repeat(len).chars().take(len - 13).collect::<String>()))
            .collect();
        for (i, url) in urls.iter().enumerate() {
            let qr = encode(url.as_bytes()).unwrap();
            let mut out = format!("P1\n{} {}\n", qr.size + 8, qr.size + 8);
            for r in 0..qr.size + 8 {
                for c in 0..qr.size + 8 {
                    let inside = r >= 4 && c >= 4 && r < qr.size + 4 && c < qr.size + 4;
                    let dark = inside && qr.get(r - 4, c - 4);
                    out.push(if dark { '1' } else { '0' });
                    out.push(' ');
                }
                out.push('\n');
            }
            std::fs::write(format!("{dir}/qr_v{}_{i}.pbm", qr.version), out).unwrap();
        }
    }
}
