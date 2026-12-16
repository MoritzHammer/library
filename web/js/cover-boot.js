// Setzt die Cover-Attribute vor dem ersten Paint (T71). Klassisches Skript, weil die CSP keine Inline-Skripte erlaubt.
// Spiegelt die Logik von cover-prefs.js applyCoverPrefsToRoot(); Standardwerte gelten ohne gespeicherte Einstellungen.
(function () {
  try {
    var p = JSON.parse(localStorage.getItem('bib_cover_prefs') || '{}') || {};
    var r = document.documentElement;
    var ov = Array.isArray(p.overlays) ? p.overlays : ['progress', 'format', 'status'];
    r.dataset.coverBadges = p.showFormatBadges === false ? 'off' : 'on';
    r.dataset.coverOv = ['progress', 'format', 'rating', 'status', 'series'].filter(function (o) { return ov.indexOf(o) !== -1; }).join(' ');
    r.dataset.coverShadow = p.shadow === 'strong' ? 'strong' : 'standard';
    r.dataset.coverSpine = p.spine === 'subtle' || p.spine === 'strong' ? p.spine : 'off';
    r.dataset.coverSize = p.coverSize === 'klein' || p.coverSize === 'gross' ? p.coverSize : 'mittel';
    if (p.placeholdersForAll === true) r.dataset.coverPhAll = 'on';
  } catch (e) {
    // Ohne Speicherzugriff gelten die CSS-Standardwerte.
  }
})();
