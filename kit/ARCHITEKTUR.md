# ARCHITEKTUR.md: Grundentscheidungen für Aufbau und Sicherheit

Gilt für jede App mit diesem Kit und liegt dort als `kit/ARCHITEKTUR.md`. Neue Apps übernehmen diese Entscheidungen, statt sie neu zu treffen. Eine Abweichung steht mit Grund in der `AGENTS.md` der App. Werte und Oberfläche regelt `RULES.md`.

**Kit** heißt: Das Kit setzt es um, die App muss es nur benutzen. **App** heißt: Das Kit kann es nicht abnehmen, die App baut es nach dieser Regel.

## 1. Rahmen

- Höchstens fünf Nutzer, kleiner Server zu Hause, Docker hinter Reverse Proxy und Authelia.
- Ein Programm in Rust (Axum), eine SQLite-Datei, Oberfläche aus HTML, CSS und JavaScript-Modulen im Programm eingebettet.
- Kein Framework und kein Buildschritt für die Oberfläche, keine zweite Datenbank, kein zusätzlicher Dienst. Das kostet Speicher und Pflege und bringt bei fünf Nutzern nichts.
- Keine fremden Skripte, Schriften oder Zähler. Alles kommt vom eigenen Server.

## 2. Aufbau

| Schicht | Ort | Regel |
| --- | --- | --- |
| Start | `src/main.rs` | Baut `Kit::init` und `app(…)`, sonst nichts |
| Bereich | `src/<bereich>.rs` | Routen, Abfragen und Tests eines Bereichs in einer Datei, ab 600 Zeilen aufteilen |
| Daten | `migrations/` | Nummeriert, nur ergänzen, nie ändern |
| Ansicht | `web/js/<ansicht>.js` | Eine Datei je Ansicht, bekommt `{ root, params, query, signal, onLeave }` vom Router |
| Einstellungen | `web/js/settings.js` | Nur Inhalt, den Aufbau gibt das Kit vor |
| Kit | `kit/`, `web/kit/` | Kopie, nie in der App ändern |

- Zustand, zu dem man zurückwill (Unterseite, Teil, Suche), steht in der Adresse.
- Was für den Nutzer gilt, liegt am Server. Was für das Gerät gilt (Modus, Hintergrund, Seitenleiste), liegt in `localStorage` und wird vor dem ersten Zeichnen gesetzt.
- Eine Änderung mit `X-Kit-Once` wirkt nur einmal, auch wenn sie zweimal ankommt. Darauf baut die Warteschlange für offline Eingetragenes. (Kit: `repeat.rs`, `outbox.js`)
- Daten fremder Dienste werden in SQLite zwischengespeichert. Fällt der Dienst aus, bleibt die App benutzbar. (Kit: `fetch.rs`)
- Tabellen mit `kit_` am Anfang gehören dem Kit.

## 3. Sicherheit

| Thema | Entscheidung | Umgesetzt |
| --- | --- | --- |
| Anmeldung | Authelia meldet an, die App speichert keine Passwörter. `Remote-User` gilt nur von Adressen in `TRUSTED_PROXIES`. Ohne diese Angabe oder mit einem offenen Netz startet die App nicht. | Kit: `config.rs`, `auth.rs` |
| Erreichbarkeit | Der Container lauscht am Host nur auf `127.0.0.1` oder im Netz des Proxys. Der Proxy setzt `Remote-User` selbst und verwirft den Wert des Browsers. | Kit: `docker-compose.yml` der Vorlage. Proxy: Betreiber |
| Zugriff | Alles unter `/api` liegt hinter der Anmeldung. Ohne Anmeldung erreichbar ist nur `/ext`, und dort weist sich jede Anfrage mit einem Schlüssel, einem Link zum einmaligen Gebrauch oder dem Link eines geteilten Regals aus. | Kit: `server.rs`, `ext.rs` |
| Trennung der Nutzer | Neues ist privat. Jede Abfrage filtert nach `user.id`. Fremdes ergibt 404, damit nicht erkennbar ist, dass es existiert. Jeder Bereich hat einen Test mit zwei Nutzern. | App, Vorbild `entries.rs` |
| Rollen | Es gibt Nutzer und einen Admin (`ADMIN_USER`). Ohne Angabe hat niemand Adminrechte. Handler der Verwaltung beginnen mit `kit.require_admin(&user)?`. Ausblenden in der Oberfläche ist kein Schutz. | Kit: `account.rs`. Aufruf: App |
| Fremde Seiten | Schreiben geht nur von der eigenen Seite, geprüft an `Origin` und `Sec-Fetch-Site`. Lesen ändert nie etwas. | Kit: `auth.rs`. Kein Schreiben per `GET`: App |
| Eingeschleustes HTML | Strenge CSP ohne Inline-Skripte und ohne `style`-Attribute, HTML nur über `render` und ``html`…` ``. | Kit: `server.rs`, `dom.js`, `check.mjs` |
| Fremdes HTML | Nur im abgeschotteten Rahmen. `allow-scripts` und `allow-same-origin` stehen nie zusammen. | Kit: `reader.js` |
| Dateien von Nutzern | Größe begrenzen, Typ am Inhalt prüfen statt am Namen, eigener Dateiname. Aktive Inhalte (HTML, SVG, Skripte) nie unter der eigenen Adresse ausliefern. | Bilder: Kit, `images.rs`, erzeugt jedes Bild neu und legt nie das Original ab. Wer ein Bild sehen darf, prüft die App. Importe: Kit, `transfer.rs`. Andere Dateien: App |
| Abrufe fremder Adressen | Nur `https`, keine internen Adressen, auch nicht nach Weiterleitung oder Namensauflösung. Grenzen für Zeit und Größe. Zugänge zu Diensten als Kopfzeile, nicht in der Adresse. | Kit: `fetch.rs`. Kein anderer Weg nach draußen: App |
| Dienste im Heimnetz | Ausnahme von der Zeile darüber, nur für Adressen aus `LAN_SERVICES`, jeweils mit Port. Eintragen kann sie nur der Betreiber, nie ein Nutzer in der Oberfläche. Eine Weiterleitung auf eine andere interne Adresse bleibt verboten. | Kit: `config.rs`, `fetch.rs` |
| Zugangsschlüssel | 256 Bit Zufall, je Nutzer, mit einzelnen Rechten und einzeln widerrufbar. Gespeichert ist nur die Prüfsumme, gezeigt wird er einmal. Er steht nur in der Kopfzeile, nie in der Adresse, weil Adressen in Protokollen landen. Verwaltung und Löschen gehen nie mit einem Schlüssel. | Kit: `ext.rs`. Rechte wählen: App |
| Knöpfe in Benachrichtigungen | Link zum einmaligen Gebrauch für genau eine Aktion eines Nutzers, gültig 48 Stunden. Nur `POST`, damit eine Linkvorschau nichts auslöst. | Kit: `notify.rs` |
| Geteilte Regale | Nichts ist von selbst öffentlich: Der Nutzer wählt aus, sieht die Vorschau und erzeugt dann den Link. 256 Bit Zufall, einzeln widerrufbar, gesucht wird nach der Prüfsumme, für den Besitzer liegt er verschlüsselt. Öffentlich sind nur Titel, Urheber, Umfang, Sterne und Bild, bei einem Jahr auch der Monat, keine Notizen und kein genaues Datum. Ein zweites Regal holt der Browser des Besuchers, nie der eigene Server, und nur von der Adresse, die der Besitzer eingetragen hat (`share_page.rs`). In fremden Seiten darf nur `/einbetten` stehen. Empfehlungen von Besuchern nimmt ein Link nur an, wenn der Besitzer es zulässt: fünf je Stunde und Adresse, höchstens 200 offene je Nutzer, als reiner Text und nur für den Besitzer sichtbar. Suchmaschinen und fremde Bildserver erfahren den Link nicht. | Kit: `share.rs`, `shares.js`. Auswahl: App |
| Begrenzung der Anfragen | Unter `/ext` 120 je Minute und Absender, bei falschen Schlüsseln 20 in zehn Minuten. Weitere öffentliche Eingaben bekommen eine eigene Grenze. | Kit: `limit.rs`. Eigene Grenzen: App |
| Zugänge zu fremden Diensten | Verschlüsselt in der Datenbank (AES-256-GCM), gebunden an Nutzer und Zweck. Der Schlüssel liegt außerhalb der Datenbank und steht nicht in der Sicherung. Die Oberfläche erfährt nur, dass etwas gespeichert ist. | Kit: `secrets.rs`. Benutzen: App |
| Inhalt von Benachrichtigungen | Push ist bis zum Gerät verschlüsselt. Bei ntfy liest der Betreiber des Servers mit, darum gehört Vertrauliches nicht in den Text. | Kit: `notify/send.rs`. Texte: App |
| Konto löschen | Löscht in einer Transaktion alles mit `user_id`. Bleibt in einer Tabelle etwas übrig, wird nichts gelöscht und es steht im Log. Alte Sicherungen enthalten die Daten, bis neuere sie ersetzen. | Kit: `account.rs`. Jede Tabelle mit `REFERENCES users(id) ON DELETE CASCADE`, Dateien und fremde Dienste in `before`: App |
| App-Sperre | Face ID oder Gerätecode je Gerät. Schützt vor fremden Blicken, nicht vor Angreifern mit Zugriff auf den Browser, und ersetzt nie die Anmeldung. | Kit: `lock.js` |
| Abgelaufene Anmeldung | Die App startet aus dem Speicher, der Proxy sieht das Öffnen also nicht. Gespeichert sind nur Seite, Skripte, Styles und Bilder der App, keine Daten. Meldet die erste Anfrage „nicht angemeldet“, öffnet die App `/?anmelden`. Diese Adresse kommt nie aus dem Speicher, darum zeigt der Proxy seine Anmeldeseite. | Kit: `login.js`, `sw-core.js`. Test in `start.mjs` |
| Offline-Speicher | Nur ausdrücklich erlaubte Pfade, geleert bei 401, 403, Umleitung zur Anmeldung und Nutzerwechsel. Noch nicht Gesendetes trägt den Namen seines Nutzers und wird nie unter einem anderen gesendet oder gezeigt. | Kit: `sw-core.js`, `outbox.js`. Liste: `web/sw.js` |
| Geheimnisse | Nur über Umgebungsvariablen oder die vom Kit erzeugten Dateien `secret.key` und `push.key` in `/data`, nie im Repository, im Log oder in Fehlermeldungen. | Kit: `secrets.rs`. Eigene: App |
| Fehler | Der Nutzer sieht einen verständlichen Satz, Einzelheiten stehen nur im Log. | Kit: `error.rs` |
| Container | Dateisystem nur lesbar, keine Sonderrechte, Grenzen für Speicher und Prozesse. | Kit: `docker-compose.yml` der Vorlage |

## 4. Daten nie verlieren

- Löschen setzt `deleted_at` und bietet „Rückgängig“ an. Endgültig gelöscht wird nur im Papierkorb, von Hand oder nach 30 Tagen. (Kit: `trash.rs`. Die App trägt jede Tabelle in `TRASH` ein)
- Ein Import zeigt vorher, was ankommt, und übernimmt ganz oder gar nicht. (Kit: `transfer.rs`)
- Schreiben, das zusammengehört, läuft in einer Transaktion mit `begin_write`. (Kit prüft)
- Vor jeder Umstellung der Datenbank entsteht eine Sicherung, sonst startet das Update nicht. Die letzten drei bleiben. (Kit)
- Jede Nacht entsteht eine weitere, die letzten sieben bleiben, dazu drei von Hand. Jede Kopie davon wird geöffnet und geprüft, bevor eine alte weicht. Alle stehen unter Einstellungen, Verwaltung. (Kit: `backup.rs`, `nightly.rs`)
- Diese Sicherungen liegen auf demselben Datenträger und enthalten weder Bilder noch `secret.key` und `push.key`. Eine regelmäßige Kopie an einen anderen Ort richtet der Betreiber ein.
- Ein Export ist keine Sicherung.

## 5. Prüfen und ausliefern

| Prüfung | Bricht ab bei | Umgesetzt |
| --- | --- | --- |
| Abhängigkeiten | Bekannter Lücke, zurückgezogener Fassung, Code von außerhalb crates.io oder etwas selbst Eingebundenem, das niemand mehr pflegt | Kit: `kit/deny.toml` mit cargo-deny |
| GitHub-Abläufe | Zu weiten Rechten, Actions ohne Prüfsumme, eingeschleusten Befehlen | Kit: zizmor in der `ci.yml` der Vorlage |
| Updates | Nichts, Dependabot schlägt sie nach sieben Tagen als Pull Request vor | Kit: `dependabot.yml` der Vorlage |
| Startzeit | Zu langem Start, zu vielen Anfragen, zu vielen Daten, gemischten Versionen nach einem Update, hängender Anmeldung | Kit: `kit/start.mjs`. Aufruf mit `startTests`: App |

Die ersten beiden laufen auch jeden Montag, weil neue Lücken bekannt werden, ohne dass sich hier etwas ändert.

- Änderungen laufen über einen Pull Request. Zusammengeführt wird nur bei grüner Prüfung: `kit/check.mjs`, `cargo test`, Browser-Tests gegen das echte Programm.
- Ein Image entsteht nur aus einem Release mit Versionsnummer. Auf dem Server steht eine feste Version, nie `latest`.
- Vorher sichern, dann aktualisieren. Migrationen gehen nur vorwärts, der Weg zurück ist die Sicherung.
