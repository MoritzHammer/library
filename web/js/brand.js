// Bibliothek-Logo als Inline-SVG. Der Buchrücken nutzt currentColor und folgt
// damit Tag- und Nachtmodus der App; Gelb, Blau und Rot sind feste Markenfarben.
// Vorlage: design/icons/logo-static.svg

export function brandMarkSvg({ animated = false, className = '' } = {}) {
  const cls = ['brand-mark', animated ? 'brand-mark--animated' : '', className].filter(Boolean).join(' ');
  return `<svg class="${cls}" viewBox="52 52 408 408" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
    <rect class="bm-spine" x="52" y="52" width="88" height="408" fill="currentColor"/>
    <path class="bm-yellow" d="M168 52H251A95 95 0 0 1 251 242H168Z" fill="#FBBF00"/>
    <path class="bm-blue" d="M168 276A184 184 0 0 1 352 460H168Z" fill="#0A58EA"/>
    <path class="bm-red" d="M374 52H460V242L417 198L374 242Z" fill="#E6231C"/>
  </svg>`;
}

// Favicon passend zum gewählten App-Thema setzen. Ohne Wahl folgt icon.svg
// per prefers-color-scheme dem System.
export function syncFavicon(night) {
  const link = document.getElementById('favicon-svg');
  if (!link) return;
  const href = night === null || night === undefined
    ? '/icons/icon.svg?v=3'
    : `/icons/icon-${night ? 'dark' : 'light'}.svg?v=3`;
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}
