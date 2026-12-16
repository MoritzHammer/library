# iOS-App „Bibliothek“

Die App ist eine Hülle um die Web-App: Sie öffnet `<Server>/app` in einem Vollbild-WebView und teilt dessen Cookies (Authelia-Login bleibt erhalten). Sie braucht keine bezahlte Apple-Entwicklerlizenz, sondern wird als unsignierte `.ipa` über SideStore oder AltStore mit einer kostenlosen Apple-ID installiert.

## Build (GitHub Actions)

- Workflow `.github/workflows/ios.yml` läuft manuell (`workflow_dispatch`) oder bei Tags `v*`.
- Ergebnis: `Bibliothek.ipa` als Artefakt. Bei Tags zusätzlich am GitHub-Release (`Bibliothek-<Tag>.ipa`).
- Bundle-ID-Präfix in `ios/project.yml` (`bundleIdPrefix`) anpassen.

## Installation mit SideStore oder AltStore

1. SideStore bzw. AltStore nach Anleitung des Projekts auf dem iPhone einrichten (einmalig, mit Computer bzw. Pairing-Datei).
2. Die `Bibliothek.ipa` in SideStore/AltStore öffnen und installieren.
3. Beim ersten Start die Server-Adresse eingeben (nur `https://`, ohne `/app`).

**Wichtig bei kostenloser Apple-ID:**

- Die Signatur gilt **7 Tage** und muss danach erneuert werden.
- Es sind höchstens **3 aktive** sideloadete Apps gleichzeitig möglich.
- SideStore/AltStore erneuern die Signatur automatisch, wenn das iPhone im selben WLAN wie der Rechner bzw. das Pairing-Gerät ist. Ohne Erneuerung läuft die App nach Ablauf nicht mehr.

## Bedienung

- **Server-Adresse ändern:** Im Verbindungsfehler „Server ändern“ wählen oder in der iOS-App „Einstellungen > Bibliothek“ den Schalter „Server-Adresse zurücksetzen“ aktivieren; beim nächsten Öffnen fragt die App neu.
- **Zurück wischen** wie im Safari; **nach unten ziehen** lädt die Seite neu.
- **Externe Links** öffnen sich im Safari-Sheet, **Downloads** (EPUB, ZIP) landen im Teilen-Sheet.
- **ISBN-Scanner:** Die Kamera wird beim ersten Scan angefragt (Erlaubnis in den iOS-Einstellungen).
- **Tag/Nacht:** Die Statusleiste folgt dem Modus der Web-App.

## Authelia

- Die Login-Sitzung hängt an den Authelia-Cookies. Wie lange sie gilt, bestimmt die Session-Dauer in der Authelia-Konfiguration.
- Läuft die Sitzung ab, zeigt die App die Login-Seite von Authelia im WebView. Danach bleibt der Login bestehen.

## Alternative ohne Sideloading

Die Web-App lässt sich auch ohne iOS-App nutzen: in Safari die Adresse öffnen und „Zum Home-Bildschirm“ wählen (PWA).
