// Setzt Hintergrund, Seitenbreite und Seitenleiste vor dem ersten Paint (kein Flackern).
// Eigene Datei, weil die CSP keine Inline-Skripte erlaubt. Quelle: localStorage bib_ui_prefs, Regeln wie in ui-prefs.js.
(function () {
  // Bunt lag bis 0.3.49 unter einem eigenen Namen. Das Kit liest mh_bunt (theme-boot.js, lädt danach).
  try {
    if (localStorage.getItem('lib_bunt_mode') === '1') localStorage.setItem('mh_bunt', '1');
    localStorage.removeItem('lib_bunt_mode');
  } catch (e) { /* Speicher gesperrt: ohne Bunt */ }
  // Startseite und Profile (/, /u/…) sind öffentlich und folgen dem Gerät des Besuchers.
  if (location.pathname.indexOf('/app') !== 0) document.documentElement.setAttribute('data-guest', 'wahl');
  var h = document.documentElement, bg = 'sanft', n = 40, w = 'standard', p = {};
  try {
    p = JSON.parse(localStorage.getItem('bib_ui_prefs') || '{}') || {};
    if (['schlicht', 'sanft', 'warm', 'kuehl', 'bauhaus', 'aurora', 'sonnenuntergang', 'raster', 'punkte', 'wellen', 'konfetti', 'papier', 'terrazzo', 'memphis', 'blasen', 'buchstaben', 'buecherregal', 'weltraum', 'dschungel', 'lesezeichen', 'papierflieger', 'regen', 'berge', 'katzen'].indexOf(p.bg) >= 0) bg = p.bg;
    if (isFinite(Number(p.bgIntensity))) n = Math.round(Math.min(100, Math.max(0, Number(p.bgIntensity))));
    if (['schmal', 'standard', 'breit', 'voll'].indexOf(p.pageWidth) >= 0) w = p.pageWidth;
  } catch (e) { /* Speicher gesperrt: Standard verwenden */ }
  h.setAttribute('data-bg', bg);
  // Muster-Stile (SVG) setzen das Bild erst nach ui-prefs.js; bis dahin zeigt der Hintergrund den Grundton.
  h.setAttribute('data-bg-kind', ['raster','punkte','wellen','konfetti','papier','terrazzo','memphis','blasen','buchstaben','buecherregal','weltraum','dschungel','lesezeichen','papierflieger','regen','berge','katzen'].indexOf(bg) >= 0 ? 'svg' : '');
  h.style.setProperty('--bg-int', String(n));
  h.setAttribute('data-page-width', w);
  // Seitenleiste: gemerkter Schalter gewinnt, sonst Standard. Standard ist rechts; links nur bei
  // explizitem Wert (Version v 2, siehe ui-prefs.js readRaw).
  var open = (p.sidebarOpen === null || p.sidebarOpen === undefined)
    ? p.sidebarDefault !== 'closed' && !window.matchMedia('(max-width: 1200px)').matches
    : !!p.sidebarOpen;
  h.setAttribute('data-sidebar', open ? 'open' : 'closed');
  h.setAttribute('data-sidebar-side', p.v === 2 && p.sidebarSide === 'left' ? 'left' : 'right');
})();
