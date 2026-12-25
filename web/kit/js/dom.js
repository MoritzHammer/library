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

/** html`<p>${titel}</p>` maskiert jeden Wert. Verschachtelte html`` und Listen davon bleiben HTML. */
export function html(strings, ...values) {
  return new SafeHtml(strings.reduce((out, s, i) => out + s + (i < values.length ? part(values[i]) : ''), ''));
}

/** Einziger Weg, HTML in die Seite zu schreiben. Nimmt nur Ergebnisse von html``. */
export function render(el, content) {
  if (!(content instanceof SafeHtml)) throw new TypeError('render() erwartet html`…`');
  el.innerHTML = content.text;
  return el;
}
