// Hintergrund-Muster (T73): SVG, das für die volle Fenstergröße deterministisch aus Startwert,
// Mustergröße und Farben erzeugt wird. Keine Kachel, daher keine sichtbare Wiederholung.
// Formen werden je Farbe zu wenigen Pfaden gebündelt, damit das SVG klein bleibt (unter ca. 60 KB).
// Der Startwert ist der einzige Zufall: gleiche Eingaben ergeben immer dasselbe Bild.
// Die Farben kommen aus den CSS-Tokens und werden als Hex in das SVG geschrieben (ein Hintergrund-SVG
// kann die Seiten-Variablen nicht lesen).

const MAX_ELEMENTS = 480; // Obergrenze für die Dichte, sonst wächst die Zahl der Formen auf großen Fenstern
const BASE_SPACING = 150; // Abstand in px bei Mustergröße 100 %
const DEFAULT_HEX = { ink: '#111111', paper: '#F5F2EC', blue: '#144DB3', red: '#C42222', yellow: '#F2B705', green: '#196A3B', muted: '#54504A' };
const PAL_KEYS = Object.keys(DEFAULT_HEX);

const f = (v) => Math.round(v * 10) / 10;

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Bridson-Poisson-Disc: Punkte mit Mindestabstand r, ohne Überlappung. Gleicher rnd, gleiche Punkte.
function poisson(rnd, w, h, r) {
  const cell = r / Math.SQRT2;
  const gw = Math.ceil(w / cell);
  const gh = Math.ceil(h / cell);
  const grid = new Int32Array(gw * gh).fill(-1);
  const pts = [];
  const active = [];
  const add = (p) => {
    pts.push(p);
    active.push(pts.length - 1);
    grid[Math.floor(p.y / cell) * gw + Math.floor(p.x / cell)] = pts.length - 1;
  };
  add({ x: rnd() * w, y: rnd() * h });
  while (active.length) {
    const ai = Math.floor(rnd() * active.length);
    const p = pts[active[ai]];
    let found = false;
    for (let t = 0; t < 24 && !found; t += 1) {
      const ang = rnd() * Math.PI * 2;
      const rad = r * (1 + rnd());
      const x = p.x + Math.cos(ang) * rad;
      const y = p.y + Math.sin(ang) * rad;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const gx = Math.floor(x / cell);
      const gy = Math.floor(y / cell);
      let ok = true;
      for (let j = Math.max(0, gy - 2); j <= Math.min(gh - 1, gy + 2) && ok; j += 1) {
        for (let i = Math.max(0, gx - 2); i <= Math.min(gw - 1, gx + 2); i += 1) {
          const idx = grid[j * gw + i];
          if (idx >= 0) {
            const q = pts[idx];
            if ((q.x - x) ** 2 + (q.y - y) ** 2 < r * r) {
              ok = false;
              break;
            }
          }
        }
      }
      if (ok) {
        add({ x, y });
        found = true;
      }
    }
    if (!found) {
      active[ai] = active[active.length - 1];
      active.pop();
    }
  }
  return pts;
}

// ─── Pfad-Helfer (alles in px, Ausgabe als SVG-Pfaddaten) ───
const circPath = (x, y, r) => `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0Z`;
const rot = (px, py, th) => [px * Math.cos(th) - py * Math.sin(th), px * Math.sin(th) + py * Math.cos(th)];
const polyPath = (pts) => `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z`;
const openPath = (pts) => `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}`;
// Polygon aus lokalen Punkten, um (x,y) gedreht.
const place = (x, y, th, local) => local.map(([u, v]) => {
  const [rx, ry] = rot(u, v, th);
  return [x + rx, y + ry];
});
const rectLocal = (w, h) => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];

// Szene: sammelt Formen, gruppiert nach Farbe, und gibt das SVG aus.
class Scene {
  constructor({ w, h, r, rnd, pal }) {
    Object.assign(this, { w, h, r, rnd, pal });
    this.fills = new Map();
    this.strokes = new Map();
    this.raw = [];
  }

  rng(a, b) { return a + this.rnd() * (b - a); }

  pick(list) { return list[Math.floor(this.rnd() * list.length)]; }

  points(mult = 1) { return poisson(this.rnd, this.w, this.h, this.r * mult); }

  fill(col, d, op = 1) {
    const k = `${col}|${op}`;
    if (!this.fills.has(k)) this.fills.set(k, { col, op, parts: [] });
    this.fills.get(k).parts.push(d);
  }

  stroke(col, sw, d, op = 1, dash = '') {
    const width = f(Math.max(1.2, sw));
    const k = `${col}|${width}|${op}|${dash}`;
    if (!this.strokes.has(k)) this.strokes.set(k, { col, width, op, dash, parts: [] });
    this.strokes.get(k).parts.push(d);
  }

  svg(alpha) {
    const out = [];
    for (const { col, op, parts } of this.fills.values()) {
      out.push(`<path fill="${this.pal[col]}" fill-opacity="${op}" d="${parts.join('')}"/>`);
    }
    for (const { col, width, op, dash, parts } of this.strokes.values()) {
      const da = dash ? ` stroke-dasharray="${dash}"` : '';
      out.push(`<path fill="none" stroke="${this.pal[col]}" stroke-width="${width}" stroke-opacity="${op}" stroke-linecap="round" stroke-linejoin="round"${da} d="${parts.join('')}"/>`);
    }
    out.push(...this.raw);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" preserveAspectRatio="xMidYMid slice"><g opacity="${alpha}">${out.join('')}</g></svg>`;
  }
}

// Schriftzeichen aus Strichen (Einheitsquadrat), damit keine Schrift geladen werden muss.
const GLYPHS = {
  I: [[[0.5, 0], [0.5, 1]]],
  L: [[[0.2, 0], [0.2, 1], [0.85, 1]]],
  T: [[[0, 0], [1, 0]], [[0.5, 0], [0.5, 1]]],
  H: [[[0.15, 0], [0.15, 1]], [[0.85, 0], [0.85, 1]], [[0.15, 0.5], [0.85, 0.5]]],
  E: [[[0.9, 0], [0.15, 0], [0.15, 1], [0.9, 1]], [[0.15, 0.5], [0.7, 0.5]]],
  A: [[[0.05, 1], [0.5, 0], [0.95, 1]], [[0.25, 0.6], [0.75, 0.6]]],
  X: [[[0.05, 0], [0.95, 1]], [[0.95, 0], [0.05, 1]]],
  V: [[[0.05, 0], [0.5, 1], [0.95, 0]]],
  Z: [[[0.05, 0], [0.95, 0], [0.05, 1], [0.95, 1]]],
  U: [[[0.15, 0], [0.15, 0.6], ...Array.from({ length: 13 }, (_, i) => {
    const a = Math.PI - (Math.PI * i) / 12;
    return [0.5 + 0.35 * Math.cos(a), 0.65 + 0.35 * Math.sin(a)];
  }), [0.85, 0]]],
  O: [Array.from({ length: 25 }, (_, i) => {
    const a = (Math.PI * 2 * i) / 24;
    return [0.5 + 0.4 * Math.cos(a), 0.5 + 0.4 * Math.sin(a)];
  })],
};
const GLYPH_KEYS = Object.keys(GLYPHS);

// Jede Stilbeschreibung: draw(S) füllt die Szene. gain skaliert die Deckkraft je Stil.
const STYLE_DEFS = {
  raster: {
    gain: 0.85,
    draw(S) {
      for (const p of S.points(1)) {
        const s = S.r * S.rng(0.22, 0.4);
        const th = S.rng(0, Math.PI / 2);
        const pts = place(p.x, p.y, th, rectLocal(s, s));
        const c = S.pick(['blue', 'red', 'yellow', 'ink']);
        if (S.rnd() < 0.3) S.stroke(c, S.r * 0.02, polyPath(pts));
        else S.fill(c, polyPath(pts));
      }
    },
  },
  punkte: {
    gain: 0.9,
    draw(S) {
      for (const p of S.points(0.8)) {
        const rr = S.r * S.rng(0.05, 0.18);
        const c = S.rnd() < 0.6 ? 'ink' : S.pick(['blue', 'red', 'yellow']);
        if (S.rnd() < 0.2) S.stroke(c, S.r * 0.025, circPath(p.x, p.y, rr * 1.3));
        else S.fill(c, circPath(p.x, p.y, rr));
      }
    },
  },
  wellen: {
    gain: 0.9,
    draw(S) {
      const gap = S.r * 0.42;
      for (let y = gap * S.rng(0.2, 1); y < S.h + gap; y += gap * S.rng(0.8, 1.2)) {
        const c = S.pick(['blue', 'blue', 'ink', 'red', 'yellow']);
        const seg = S.r * S.rng(0.5, 0.7);
        const pts = [[-seg, y]];
        for (let x = -seg; x < S.w + seg; x += seg) {
          const amp = S.r * S.rng(0.06, 0.16) * (S.rnd() < 0.5 ? -1 : 1);
          pts.push([x + seg / 2, y + amp, 'q']);
          pts.push([x + seg, y + S.r * S.rng(-0.02, 0.02)]);
        }
        let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
        for (let i = 1; i < pts.length; i += 2) {
          d += `Q${f(pts[i][0])} ${f(pts[i][1])} ${f(pts[i + 1][0])} ${f(pts[i + 1][1])}`;
        }
        S.stroke(c, S.r * 0.035, d);
      }
    },
  },
  konfetti: {
    gain: 0.85,
    draw(S) {
      for (const p of S.points(0.9)) {
        const c = S.pick(['red', 'blue', 'yellow', 'green', 'ink']);
        const th = S.rng(0, Math.PI * 2);
        const kind = S.rnd();
        if (kind < 0.45) {
          S.fill(c, polyPath(place(p.x, p.y, th, rectLocal(S.r * 0.12, S.r * 0.3))));
        } else if (kind < 0.75) {
          const t = S.r * S.rng(0.12, 0.22);
          S.fill(c, polyPath(place(p.x, p.y, th, [[0, -t], [t * 0.87, t * 0.5], [-t * 0.87, t * 0.5]])));
        } else {
          S.fill(c, circPath(p.x, p.y, S.r * S.rng(0.05, 0.1)));
        }
      }
    },
  },
  papier: {
    gain: 1,
    draw(S) {
      // Lose Seiten mit Textzeilen und Eselsohr.
      for (const p of S.points(1.15)) {
        const th = S.rng(-0.5, 0.5);
        const w = S.r * 0.5;
        const h = S.r * 0.66;
        const e = w * 0.26;
        const c = S.pick(['muted', 'muted', 'blue', 'red', 'yellow']);
        S.fill(c, polyPath(place(p.x, p.y, th, [[-w / 2, -h / 2], [w / 2 - e, -h / 2], [w / 2, -h / 2 + e], [w / 2, h / 2], [-w / 2, h / 2]])), 0.5);
        S.fill('ink', polyPath(place(p.x, p.y, th, [[w / 2 - e, -h / 2], [w / 2, -h / 2 + e], [w / 2 - e, -h / 2 + e]])), 0.7);
        for (let i = 0; i < 5; i += 1) {
          const y = -h / 2 + h * (0.3 + i * 0.13);
          const end = i === 4 ? w * S.rng(-0.1, 0.2) : w * 0.34;
          S.stroke('ink', S.r * 0.018, openPath(place(p.x, p.y, th, [[-w * 0.34, y], [end, y]])), 0.6);
        }
      }
    },
  },
  terrazzo: {
    gain: 0.75,
    draw(S) {
      for (const p of S.points(0.6)) {
        const n = 5 + Math.floor(S.rnd() * 3);
        const rr = S.r * S.rng(0.08, 0.2);
        const th = S.rng(0, Math.PI * 2);
        const pts = [];
        for (let i = 0; i < n; i += 1) {
          const a = th + (Math.PI * 2 * i) / n;
          const k = rr * S.rng(0.6, 1.1);
          pts.push([p.x + Math.cos(a) * k, p.y + Math.sin(a) * k]);
        }
        S.fill(S.pick(['ink', 'muted', 'red', 'blue', 'yellow', 'green']), polyPath(pts), 0.9);
      }
    },
  },
  lesezeichen: {
    gain: 0.9,
    draw(S) {
      for (const p of S.points(1)) {
        const w = S.r * 0.2;
        const h = S.r * S.rng(0.6, 0.8);
        const th = S.rng(-0.15, 0.15);
        const pts = place(p.x, p.y, th, [
          [-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [0, h / 2 - w * 0.6], [-w / 2, h / 2],
        ]);
        S.fill(S.pick(['red', 'blue', 'yellow', 'ink']), polyPath(pts));
      }
    },
  },
  buchstaben: {
    gain: 0.8,
    draw(S) {
      for (const p of S.points(1.05)) {
        const g = S.r * 0.5;
        const th = S.rng(-0.2, 0.2);
        const c = S.pick(['ink', 'red', 'blue', 'yellow']);
        const glyph = GLYPHS[S.pick(GLYPH_KEYS)];
        for (const line of glyph) {
          const pts = line.map(([u, v]) => {
            const [rx, ry] = rot((u - 0.5) * g, (v - 0.5) * g, th);
            return [p.x + rx, p.y + ry];
          });
          S.stroke(c, g * 0.14, openPath(pts));
        }
      }
    },
  },
  buecherregal: {
    gain: 0.9,
    draw(S) {
      const rowH = S.r * 1.4;
      const cols = ['red', 'blue', 'yellow', 'green', 'ink', 'muted'];
      const top0 = -rowH * S.rng(0, 1);
      for (let top = top0; top < S.h; top += rowH) {
        const shelf = top + rowH;
        let x = -S.r * S.rng(0, 1);
        while (x < S.w) {
          const bw = rowH * S.rng(0.14, 0.24);
          if (S.rnd() > 0.2) {
            const bh = rowH * S.rng(0.55, 0.92);
            S.fill(S.pick(cols), `M${f(x)} ${f(shelf - bh)}h${f(bw)}v${f(bh)}h${f(-bw)}Z`);
          }
          x += bw + rowH * S.rng(0, 0.02);
        }
        S.fill('ink', `M-10 ${f(shelf)}h${f(S.w + 20)}v${f(rowH * 0.03 + 3)}h${f(-S.w - 20)}Z`);
      }
    },
  },
  weltraum: {
    gain: 0.9,
    draw(S) {
      const stars = Math.min(260, Math.floor((S.w * S.h) / (S.r * S.r * 0.25)));
      for (let i = 0; i < stars; i += 1) {
        const x = S.rnd() * S.w;
        const y = S.rnd() * S.h;
        S.fill('ink', circPath(x, y, Math.max(0.8, S.r * S.rng(0.008, 0.018))), 0.9);
      }
      for (const p of poisson(S.rnd, S.w, S.h, S.r * 1.6)) {
        const pr = S.r * S.rng(0.2, 0.42);
        const c = S.pick(['blue', 'red', 'yellow', 'green']);
        S.fill(c, circPath(p.x, p.y, pr));
        if (S.rnd() < 0.6) {
          const th = S.rng(-0.4, 0.4);
          const rx = pr * S.rng(1.6, 2.1);
          const ry = pr * 0.4;
          const d = `M${f(-rx)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(2 * rx)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(-2 * rx)} 0`;
          S.raw.push(`<path fill="none" stroke="${S.pal.ink}" stroke-width="${f(Math.max(2, pr * 0.14))}" opacity="0.85" transform="translate(${f(p.x)} ${f(p.y)}) rotate(${f((th * 180) / Math.PI)})" d="${d}"/>`);
        }
      }
    },
  },
  dschungel: {
    gain: 1,
    draw(S) {
      // Fächer aus mehreren Blättern, dazwischen einzelne Blüten.
      for (const p of S.points(1.1)) {
        if (S.rnd() < 0.16) {
          const c = S.pick(['red', 'yellow']);
          const R = S.r * 0.1;
          for (let i = 0; i < 5; i += 1) {
            const a = (Math.PI * 2 * i) / 5;
            S.fill(c, circPath(p.x + Math.cos(a) * R, p.y + Math.sin(a) * R, R * 0.72));
          }
          S.fill('paper', circPath(p.x, p.y, R * 0.6), 1);
          continue;
        }
        const n = 3 + Math.floor(S.rnd() * 4);
        const dir = S.rng(0, Math.PI * 2);
        const L = S.r * S.rng(0.5, 0.75);
        for (let i = 0; i < n; i += 1) {
          const th = dir + (i - (n - 1) / 2) * 0.48;
          const len = L * (1 - Math.abs(i - (n - 1) / 2) * 0.12);
          const q = (u, v) => {
            const [x, y] = rot(u * len, v * len, th);
            return `${f(p.x + x)} ${f(p.y + y)}`;
          };
          S.fill(i % 2 ? 'blue' : 'green', `M${q(0, 0)}Q${q(0.5, 0.22)} ${q(1, 0)}Q${q(0.5, -0.22)} ${q(0, 0)}Z`, i % 2 ? 0.55 : 0.95);
          S.stroke('paper', S.r * 0.012, `M${q(0.12, 0)}L${q(0.86, 0)}`, 0.9);
        }
      }
    },
  },
  blasen: {
    gain: 0.9,
    draw(S) {
      for (const p of S.points(0.7)) {
        const br = S.r * S.rng(0.08, 0.27);
        S.fill('blue', circPath(p.x, p.y, br), 0.2);
        S.stroke('blue', Math.max(1.5, S.r * 0.02), circPath(p.x, p.y, br));
        const a0 = S.rng(-2.7, -2.2);
        const arc = [0, 1, 2].map((i) => {
          const a = a0 + (i * 0.35);
          return [p.x + Math.cos(a) * br * 0.7, p.y + Math.sin(a) * br * 0.7];
        });
        S.stroke('ink', Math.max(1.5, S.r * 0.02), openPath(arc), 0.7);
      }
    },
  },
  memphis: {
    gain: 0.9,
    draw(S) {
      for (const p of S.points(0.9)) {
        const kind = S.rnd();
        const th = S.rng(0, Math.PI * 2);
        if (kind < 0.25) {
          const seg = S.r * 0.11;
          const pts = [];
          for (let i = 0; i < 6; i += 1) pts.push([(i - 2.5) * seg, i % 2 ? seg * 0.5 : -seg * 0.5]);
          S.stroke('ink', S.r * 0.025, openPath(place(p.x, p.y, th, pts)));
        } else if (kind < 0.5) {
          S.fill(S.pick(['red', 'yellow', 'blue']), circPath(p.x, p.y, S.r * S.rng(0.12, 0.2)));
        } else if (kind < 0.75) {
          const t = S.r * S.rng(0.16, 0.24);
          S.fill(S.pick(['blue', 'red', 'ink']), polyPath(place(p.x, p.y, th, [[0, -t], [t * 0.87, t * 0.5], [-t * 0.87, t * 0.5]])));
        } else if (kind < 0.9) {
          const d = S.r * 0.12;
          const dots = [];
          for (let i = -1; i <= 1; i += 1) for (let j = -1; j <= 1; j += 1) dots.push(circPath(p.x + i * d, p.y + j * d, S.r * 0.03));
          S.fill('ink', dots.join(''));
        } else {
          const R = S.r * S.rng(0.14, 0.2);
          S.fill('yellow', `M${f(p.x - R)} ${f(p.y)}A${f(R)} ${f(R)} 0 0 1 ${f(p.x + R)} ${f(p.y)}Z`);
        }
      }
    },
  },
  regen: {
    gain: 1,
    draw(S) {
      // Bunte Schirme im Regen. Unter einem Schirm bleibt es trocken.
      const umbrellas = poisson(S.rnd, S.w, S.h, S.r * 2.1).map((p) => ({ ...p, R: S.r * S.rng(0.34, 0.5) }));
      for (const p of S.points(0.42)) {
        if (umbrellas.some((u) => Math.abs(u.x - p.x) < u.R * 1.25 && p.y > u.y - u.R * 1.6 && p.y < u.y + u.R * 1.5)) continue;
        const len = S.r * S.rng(0.14, 0.26);
        S.stroke('blue', S.r * 0.026, openPath([[p.x, p.y], [p.x - len * 0.22, p.y + len]]), 0.75);
      }
      for (const { x, y, R } of umbrellas) {
        const k = R / 3;
        const c = S.pick(['red', 'yellow', 'blue', 'green']);
        S.fill(c, `M${f(x - R)} ${f(y)}A${f(R)} ${f(R)} 0 0 1 ${f(x + R)} ${f(y)}a${f(k)} ${f(k * 0.6)} 0 0 0 ${f(-2 * k)} 0a${f(k)} ${f(k * 0.6)} 0 0 0 ${f(-2 * k)} 0a${f(k)} ${f(k * 0.6)} 0 0 0 ${f(-2 * k)} 0Z`);
        S.stroke('ink', R * 0.07, `M${f(x)} ${f(y - R * 1.1)}V${f(y - R)}M${f(x)} ${f(y - k * 0.5)}V${f(y + R * 0.85)}a${f(R * 0.14)} ${f(R * 0.14)} 0 0 1 ${f(-R * 0.28)} 0`);
      }
    },
  },
  berge: {
    gain: 1,
    draw(S) {
      S.fill('yellow', circPath(S.w * S.rng(0.2, 0.8), S.h * S.rng(0.12, 0.3), S.r * S.rng(0.45, 0.7)), 0.9);
      const layers = [['blue', 0.4], ['green', 0.55], ['ink', 0.75], ['blue', 0.95]];
      layers.forEach(([c, op], li) => {
        const base = S.h * (0.5 + li * 0.13);
        const amp = S.h * (0.12 + 0.02 * (li === 2 ? 1 : 0));
        const k1 = S.rng(1.5, 3) / S.w;
        const k2 = S.rng(3, 6) / S.w;
        const p1 = S.rng(0, 6);
        const p2 = S.rng(0, 6);
        const pts = [[-10, S.h + 10]];
        for (let x = -10; x <= S.w + 10; x += S.w / 48) {
          const y = base - amp * (0.6 * Math.sin(x * k1 * Math.PI * 2 + p1) + 0.4 * Math.sin(x * k2 * Math.PI * 2 + p2));
          pts.push([x, y]);
        }
        pts.push([S.w + 10, S.h + 10]);
        S.fill(c, polyPath(pts), op);
      });
    },
  },
  katzen: {
    gain: 1,
    draw(S) {
      // Sitzende Katze von vorn: Körper, Kopf mit Ohren und Augen, geschwungener Schwanz.
      for (const p of S.points(1.15)) {
        const s = S.r * S.rng(0.26, 0.38);
        const th = S.rng(-0.12, 0.12);
        const flip = S.rnd() < 0.5 ? -1 : 1;
        const c = S.pick(['ink', 'ink', 'red', 'blue', 'yellow']);
        const at = (u, v) => {
          const [x, y] = rot(u * s * flip, v * s, th);
          return `${f(p.x + x)} ${f(p.y + y)}`;
        };
        const dot = (u, v, r) => {
          const [x, y] = rot(u * s * flip, v * s, th);
          return circPath(p.x + x, p.y + y, r * s);
        };
        S.stroke(c, s * 0.17, `M${at(0.35, 0.9)}C${at(1.15, 1)} ${at(1.2, 0.35)} ${at(0.85, 0.1)}`);
        S.fill(c, `M${at(-0.55, 1)}C${at(-0.62, 0.3)} ${at(-0.34, 0)} ${at(0, 0)}C${at(0.34, 0)} ${at(0.62, 0.3)} ${at(0.55, 1)}Z`
          + `M${at(-0.42, -0.2)}L${at(-0.42, -0.95)}L${at(0, -0.6)}L${at(0.42, -0.95)}L${at(0.42, -0.2)}C${at(0.42, 0.28)} ${at(-0.42, 0.28)} ${at(-0.42, -0.2)}Z`);
        S.fill('paper', dot(-0.17, -0.28, 0.075) + dot(0.17, -0.28, 0.075), 1);
      }
    },
  },
  papierflieger: {
    gain: 1,
    draw(S) {
      for (const p of S.points(1.45)) {
        const s = S.r * S.rng(0.3, 0.44);
        const th = S.rng(-0.7, 0.3) + (S.rnd() < 0.5 ? 0 : Math.PI);
        const c = S.pick(['red', 'blue', 'yellow', 'green']);
        const q = (u, v) => {
          const [x, y] = rot(u * s, v * s, th);
          return `${f(p.x + x)} ${f(p.y + y)}`;
        };
        S.fill(c, `M${q(1, 0)}L${q(-0.7, -0.62)}L${q(-0.38, 0)}Z`, 0.95);
        S.fill(c, `M${q(1, 0)}L${q(-0.38, 0)}L${q(-0.7, 0.5)}Z`, 0.55);
        S.fill('ink', `M${q(1, 0)}L${q(-0.38, 0)}L${q(-0.5, 0.2)}Z`, 0.6);
        // Flugbahn mit Looping
        S.stroke('ink', Math.max(2, S.r * 0.016), `M${q(-0.6, 0)}C${q(-1.6, 0.5)} ${q(-2.2, -0.9)} ${q(-1.6, -0.7)}C${q(-1.1, -0.5)} ${q(-1.9, 0.7)} ${q(-2.9, 0.1)}`, 0.7, `${f(S.r * 0.045)} ${f(S.r * 0.05)}`);
      }
    },
  },
};

// Stile mit SVG (alle außer den reinen CSS-Verläufen).
export const SVG_STYLES = Object.fromEntries(Object.keys(STYLE_DEFS).map((k) => [k, true]));

function sceneFor(style, { w, h, scale, seed, pal }) {
  const area = w * h;
  const cap = Math.sqrt(area / (MAX_ELEMENTS * 0.7));
  const r = Math.max((BASE_SPACING * scale) / 100, cap);
  const rnd = mulberry32(seed ^ hashStr(style));
  return new Scene({ w, h, r, rnd, pal });
}

// Erzeugt das SVG. intensity 0 bis 100: Deckkraft = intensity/100 * 0.4 * gain.
export function buildBgSvg(style, { w, h, scale = 100, seed = 1, intensity = 40, pal = DEFAULT_HEX } = {}) {
  const def = STYLE_DEFS[style];
  if (!def) return '';
  const palette = { ...DEFAULT_HEX, ...pal };
  const S = sceneFor(style, { w, h, scale, seed, pal: palette });
  def.draw(S);
  const alpha = f2((intensity / 100) * 0.4 * def.gain);
  return S.svg(alpha);
}

function f2(v) { return Math.round(v * 100) / 100; }

// Farben der aktuellen Ansicht (Tag, Nacht, Bunt) aus den CSS-Tokens. Ungültige Werte fallen auf Standard.
export function readPalette() {
  const cs = getComputedStyle(document.body);
  const pal = {};
  for (const k of PAL_KEYS) {
    const v = cs.getPropertyValue(`--${k}`).trim();
    pal[k] = /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : DEFAULT_HEX[k];
  }
  return pal;
}

const toUrl = (svg) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

// Vorschau-Kachel: kleiner Ausschnitt in festem Startwert, Farben der aktuellen Ansicht.
const previewCache = new Map();
export function previewUrl(style, pal = readPalette()) {
  const key = `${style}|${pal.ink}|${pal.paper}|${pal.blue}|${pal.red}|${pal.yellow}|${pal.green}`;
  if (!previewCache.has(key)) {
    if (previewCache.size > 80) previewCache.clear();
    previewCache.set(key, toUrl(buildBgSvg(style, { w: 300, h: 170, scale: 50, seed: 7, intensity: 100, pal })));
  }
  return previewCache.get(key);
}

// Setzt das Hintergrundbild am Wurzelelement. Neu erzeugt wird nur, wenn sich Einstellungen oder
// Farben ändern oder das Fenster deutlich größer geworden ist (mindestens 10 % pro Richtung).
let last = null;
export function updateBgPattern({ style, intensity = 40, scale = 100, seed = 1 }) {
  const root = document.documentElement;
  if (!SVG_STYLES[style]) {
    root.style.removeProperty('--bg-svg');
    last = null;
    return;
  }
  const pal = readPalette();
  const vw = Math.max(320, root.clientWidth || window.innerWidth);
  const vh = Math.max(320, root.clientHeight || window.innerHeight);
  const sig = [style, intensity, scale, seed, pal.ink, pal.paper, pal.blue, pal.red, pal.yellow, pal.green].join('|');
  if (last && last.sig === sig && vw <= last.w && vh <= last.h) return;
  const w = Math.ceil((vw * 1.1) / 8) * 8;
  const h = Math.ceil((vh * 1.1) / 8) * 8;
  const svg = buildBgSvg(style, { w, h, scale, seed, intensity, pal });
  root.style.setProperty('--bg-svg', toUrl(svg));
  last = { sig, w, h };
}

// Beobachtet Größe und Moduswechsel (Tag, Nacht, Bunt) einmal und aktualisiert das Muster.
// onChange() liefert die aktuellen Einstellungen (wird bei Größen- und Moduswechsel aufgerufen).
let wired = false;
export function wireBgPattern(onChange) {
  if (wired) return;
  wired = true;
  let timer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, 250);
  });
  new MutationObserver(onChange).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}
