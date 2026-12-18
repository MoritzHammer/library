#!/usr/bin/env sh
# Prüft jede ausgelieferte JS-Datei einzeln.
# - `node --check a.js b.js` prüft nur die erste Datei, deshalb eine Schleife.
# - `node --check modul.js` meldet Syntaxfehler in ES-Modulen mit .js-Endung
#   nicht zuverlässig (automatische Modulerkennung). Die Module unter web/js/
#   werden deshalb ausdrücklich als ESM über stdin geprüft.
# - web/sw.js ist ein klassisches Skript und wird normal geprüft.
set -eu
cd "$(dirname "$0")/.."
status=0
count=0

if ! node --check web/sw.js; then
  echo "Syntaxfehler: web/sw.js" >&2
  status=1
fi
count=1

for f in $(find web/js -type f -name '*.js' | sort); do
  count=$((count + 1))
  if ! node --input-type=module --check < "$f"; then
    echo "Syntaxfehler: $f" >&2
    status=1
  fi
done

# Scriptable-Skripte laufen mit Top-Level-await; als Modul prüfbar.
for f in $(find web/scriptable -type f -name '*.js' 2>/dev/null | sort); do
  count=$((count + 1))
  if ! node --input-type=module --check < "$f"; then
    echo "Syntaxfehler: $f" >&2
    status=1
  fi
done

echo "JS-Syntaxcheck: $count Dateien geprüft"
exit $status
