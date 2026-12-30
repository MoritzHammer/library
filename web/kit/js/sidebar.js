// Seitenleiste: ein- und ausblenden, Seite wechseln, auf dem Gerät merken. Den Inhalt schreibt die App.
// Braucht /kit/css/sidebar.css, data-sidebar="open|closed" an <html> und einen Knopf mit data-sidebar-toggle.
const KEY = 'mh_sidebar';
const root = document.documentElement;

export function getSidebar() {
  return { open: root.dataset.sidebar !== 'closed', side: root.dataset.sidebarSide === 'left' ? 'left' : 'right' };
}

function save(state) {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* gilt dann nur bis zum Neuladen */ }
}

let onChange = save;

function paint({ open, side }) {
  root.dataset.sidebar = open ? 'open' : 'closed';
  root.dataset.sidebarSide = side;
  const label = open ? 'Seitenleiste ausblenden' : 'Seitenleiste einblenden';
  for (const btn of document.querySelectorAll('[data-sidebar-toggle]')) {
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
  dispatchEvent(new CustomEvent('kit:sidebar'));
}

/** setSidebar({ open }) oder setSidebar({ side: 'left' }): wirkt sofort und wird gemerkt. */
export function setSidebar(patch, { remember = true } = {}) {
  const next = { ...getSidebar(), ...patch };
  paint(next);
  if (remember) onChange(next);
}

/** Einmal beim Start. onChange ersetzt das Merken auf dem Gerät, falls die App selbst speichert. */
export function initSidebar(options = {}) {
  onChange = options.onChange ?? save;
  paint(getSidebar());
  document.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('[data-sidebar-toggle]')) setSidebar({ open: !getSidebar().open });
  });
  // Die Leiste beginnt unter der Kopfzeile. Die wächst mit der Schriftgröße, deshalb messen.
  const header = document.querySelector('.site-header');
  if (header) new ResizeObserver(() => root.style.setProperty('--header-now', `${header.offsetHeight}px`)).observe(header);
}
