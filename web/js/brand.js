// Bibliothek-Logo als Inline-SVG. Der Buchrücken nutzt currentColor und folgt
// damit Tag- und Nachtmodus der App; Gelb, Blau und Rot sind feste Markenfarben.
// Vorlage: design/icons/logo-static.svg

import { html } from '/kit/js/dom.js';

export function brandMarkSvg({ animated = false, className = '' } = {}) {
  const cls = ['brand-mark', animated ? 'brand-mark--animated' : '', className].filter(Boolean).join(' ');
  return html`<svg class="${cls}" viewBox="52 52 408 408" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
    <rect class="bm-spine" x="52" y="52" width="88" height="408" fill="currentColor"/>
    <path class="bm-yellow" d="M168 52H251A95 95 0 0 1 251 242H168Z" fill="#FBBF00"/>
    <path class="bm-blue" d="M168 276A184 184 0 0 1 352 460H168Z" fill="#0A58EA"/>
    <path class="bm-red" d="M374 52H460V242L417 198L374 242Z" fill="#E6231C"/>
  </svg>`;
}

export function brandMarkGridSvg({ animated = false, className = '' } = {}) {
  const cls = ['brand-mark', 'brand-mark--grid', animated ? 'brand-mark--animated' : '', className].filter(Boolean).join(' ');
  return html`<svg class="${cls}" viewBox="42 42 428 428" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
    <rect class="bm-tile bm-blue" x="42" y="42" width="136" height="136" fill="#0A58EA"/>
    <circle class="bm-tile bm-yellow" cx="256" cy="110" r="51" fill="none" stroke="#FBBF00" stroke-width="34"/>
    <rect class="bm-tile bm-red" x="334" y="42" width="68" height="136" fill="#E6231C"/>
    <g class="bm-tile bm-book">
      <path d="M42 198L110 219V318L42 297Z" fill="currentColor"/>
      <path d="M110 219L178 198V297L110 318Z" fill="currentColor" fill-opacity="0.72"/>
    </g>
    <circle class="bm-tile bm-blue" cx="256" cy="256" r="51" fill="none" stroke="#0A58EA" stroke-width="34"/>
    <path class="bm-tile bm-red" d="M334 188A136 136 0 0 1 470 324H334Z" fill="#E6231C"/>
    <rect class="bm-tile bm-yellow" x="42" y="388" width="136" height="68" fill="#FBBF00"/>
    <path class="bm-tile bm-red" d="M188 334H324V456L256 422L188 456Z" fill="#E6231C"/>
    <g class="bm-tile bm-l">
      <rect x="335.5" y="335.5" width="133" height="133" fill="none" stroke="currentColor" stroke-opacity="0.38" stroke-width="3"/>
      <path d="M402 334H470V470H334V388H402Z" fill="currentColor"/>
    </g>
  </svg>`;
}

// Favicon passend zum gewählten App-Thema setzen. Ohne Wahl folgt icon.svg
// per prefers-color-scheme dem System.
export function syncFavicon(night) {
  const link = document.getElementById('favicon-svg');
  if (!link) return;
  const href = night === null || night === undefined
    ? '/icons/icon.svg?v=5'
    : `/icons/icon-${night ? 'dark' : 'light'}.svg?v=5`;
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}
