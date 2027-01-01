// Synchron im <head> laden: setzt Darstellung, Hintergrund und Seitenleiste vor dem ersten Zeichnen.
// mh_theme ist 'day' oder 'night'. Fehlt der Wert, gilt die Einstellung des Geräts.
// Öffentliche Seiten tragen <html data-guest>: Dort gilt immer das Gerät des Besuchers, nie die Wahl aus der App.
// Eine Sperre (lock.js) verdeckt den Inhalt schon hier, sonst wäre er kurz zu sehen.
// Hintergrund und Seitenleiste gelten nur, wenn <html> das Attribut data-bg bzw. data-sidebar trägt.
(function () {
  var root = document.documentElement;
  function read(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function readObject(key) { try { return JSON.parse(read(key)) || {}; } catch (e) { return {}; } }

  var guest = root.hasAttribute('data-guest');
  var dark = matchMedia('(prefers-color-scheme: dark)');
  var saved = guest ? null : read('mh_theme');
  root.classList.toggle('is-night', saved ? saved === 'night' : dark.matches);
  root.classList.toggle('is-bunt', !guest && read('mh_bunt') === '1');
  // Ohne theme.js folgt die Seite dem Gerät von hier aus. data-guest="wahl" überlässt das theme.js.
  if (root.getAttribute('data-guest') === '') dark.addEventListener('change', function () { root.classList.toggle('is-night', dark.matches); });

  var lock = readObject('mh_lock');
  var away = Date.now() - Number(read('mh_lock_seen'));
  // Eine zurückgestellte Uhr hält die Sperre nicht offen.
  if (lock.id && !(away >= 0 && away < lock.delay * 1000)) root.classList.add('is-locked');

  if (root.hasAttribute('data-bg')) {
    var bg = readObject('mh_background');
    if (typeof bg.style === 'string') root.setAttribute('data-bg', bg.style);
    if (typeof bg.intensity === 'number') root.style.setProperty('--bg-int', String(bg.intensity));
  }
  if (root.hasAttribute('data-sidebar')) {
    var bar = readObject('mh_sidebar');
    if (typeof bar.open === 'boolean') root.setAttribute('data-sidebar', bar.open ? 'open' : 'closed');
    // Ohne eigene Wahl bleibt sie bis 1200 px zu, sonst ist am Tablet zu wenig Platz für den Inhalt.
    else if (matchMedia('(max-width: 1200px)').matches) root.setAttribute('data-sidebar', 'closed');
    if (bar.side === 'left' || bar.side === 'right') root.setAttribute('data-sidebar-side', bar.side);
  }
})();
