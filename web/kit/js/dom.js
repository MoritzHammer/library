// HTML bauen, ohne das Maskieren vergessen zu können.
export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

class SafeHtml {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}

const part = (v) => {
  if (v instanceof SafeHtml) return v.text;
  if (Array.isArray(v)) return v.map(part).join('');
  return v === null || v === undefined || v === false ? '' : esc(v);
};

// aria-pressed="${false}" muss "false" ergeben, sonst fehlt der Zustand für Screenreader.
const inAria = /\saria-[a-z]+="$/;

/** html`<p>${titel}</p>` maskiert jeden Wert. Verschachtelte html`` und Listen davon bleiben HTML. false und null ergeben nichts, außer in aria-Attributen. */
export function html(strings, ...values) {
  const value = (i) => (values[i] === false && inAria.test(strings[i]) ? 'false' : part(values[i]));
  return new SafeHtml(strings.reduce((out, s, i) => out + s + (i < values.length ? value(i) : ''), ''));
}

/** Berechnete Werte ohne style-Attribut: data-vars="--value:${pct}%;--tone:${farbe}" wird zu CSS-Variablen am Element. */
function applyVars(root) {
  for (const el of root.querySelectorAll('[data-vars]')) {
    for (const [, name, value] of el.dataset.vars.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) el.style.setProperty(name, value.trim());
    el.removeAttribute('data-vars');
  }
}

/** Einziger Weg, HTML in die Seite zu schreiben. Nimmt nur Ergebnisse von html``. */
export function render(el, content) {
  if (!(content instanceof SafeHtml)) throw new TypeError('render() erwartet html`…`');
  el.innerHTML = content.text;
  applyVars(el.content ?? el);
  return el;
}
