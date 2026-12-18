# Bibliothek für KOReader

Sendet deine KOReader-Markierungen und Notizen als Zitate an deine selbst gehostete Bibliothek.

## Installation

1. `library-highlights.koplugin.zip` in der Bibliothek unter **Einstellungen > Geräte** herunterladen und entpacken.
2. Den Ordner `library-highlights.koplugin` auf dem E-Reader nach `koreader/plugins/` kopieren.
3. KOReader neu starten.

Das ist nur einmal nötig. Spätere Versionen installierst du auf dem Gerät unter **Werkzeuge > Bibliothek > Nach Plugin-Update suchen**.

## Nutzung

- **Anmeldung:** Das Plugin nutzt deine Anmeldung aus der KOReader-Fortschrittssynchronisation.
- **Automatisch:** Geänderte Markierungen werden beim Schließen eines Buchs und beim Speichern der Einstellungen gesendet. Ohne WLAN merkt sich das Plugin das Buch und sendet es beim nächsten Kontakt.
- **Von Hand:** Unter **Werkzeuge > Bibliothek** für das offene Buch oder für alle Bücher aus dem Verlauf.
- **Status:** Zeigt, wann zuletzt gesendet wurde, was offen ist und den letzten Fehler.

## Updates und Sicherheit

KOReader prüft keine HTTPS-Zertifikate. Der Server signiert Updates deshalb mit deinem persönlichen Sync-Schlüssel (HMAC-SHA256). Passt die Signatur nicht, wird nichts installiert. Installiert wird nur nach deiner Bestätigung, die vorige Version bleibt als `.bak` im Ordner.
