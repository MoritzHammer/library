// Setzt Hintergrund, Seitenbreite und Seitenleiste vor dem ersten Paint (kein Flackern).
// Eigene Datei, weil die CSP keine Inline-Skripte erlaubt. Quelle: localStorage bib_ui_prefs, Regeln wie in ui-prefs.js.
(function () {
  var h = document.documentElement, bg = 'sanft', n = 40, w = 'standard', p = {};
  try {
    p = JSON.parse(localStorage.getItem('bib_ui_prefs') || '{}') || {};
    if (['schlicht', 'sanft', 'warm', 'kuehl', 'bauhaus', 'aurora', 'sonnenuntergang', 'raster', 'punkte', 'wellen', 'konfetti', 'papier'].indexOf(p.bg) >= 0) bg = p.bg;
    if (isFinite(Number(p.bgIntensity))) n = Math.round(Math.min(100, Math.max(0, Number(p.bgIntensity))));
    if (['schmal', 'standard', 'breit', 'voll'].indexOf(p.pageWidth) >= 0) w = p.pageWidth;
  } catch (e) { /* Speicher gesperrt: Standard verwenden */ }
  h.setAttribute('data-bg', bg);
  h.style.setProperty('--bg-int', String(n));
  h.setAttribute('data-page-width', w);
  // Seitenleiste: gemerkter Schalter gewinnt, sonst Standard. Standard ist rechts; links nur bei
  // explizitem Wert (Version v 2, siehe ui-prefs.js readRaw).
  var open = (p.sidebarOpen === null || p.sidebarOpen === undefined) ? p.sidebarDefault !== 'closed' : !!p.sidebarOpen;
  h.setAttribute('data-sidebar', open ? 'open' : 'closed');
  h.setAttribute('data-sidebar-side', p.v === 2 && p.sidebarSide === 'left' ? 'left' : 'right');
})();
