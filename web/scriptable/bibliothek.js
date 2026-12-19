// Bibliothek: Scriptable-Widget und Schnellaktionen
//
// Mittleres Widget mit zwei Knöpfen:
//   „+15 Seiten“        trägt für heute 15 Seiten ein, ohne Buch („allgemein“).
//   „Schnell hinzufügen“ fragt Titel oder ISBN ab und legt das Buch an.
// Kleines Widget: Tippen öffnet ein Menü mit beiden Aktionen.
//
// Einrichtung: In der Bibliothek unter Profil > Schnellzugriff einen Schlüssel erzeugen und
// „Skript mit Schlüssel kopieren“ wählen. Dann in Scriptable ein neues Skript anlegen, einfügen,
// einmal starten und das Widget auf den Home-Bildschirm legen (Skript: dieses Skript).
// Der Schlüssel wird beim ersten Start in den iOS-Schlüsselbund verschoben.

const SERVER = '__SERVER__';
const START_KEY = '__SCHLUESSEL__';
const SEITEN = 15;

const KEYCHAIN = 'bibliothek-schnellzugriff';
const FARBE = {
  papier: Color.dynamic(new Color('#F5F2EC'), new Color('#101113')),
  flaeche: Color.dynamic(new Color('#EAE5DC'), new Color('#181A1F')),
  tinte: Color.dynamic(new Color('#111111'), new Color('#F2EFE9')),
  grau: Color.dynamic(new Color('#54504A'), new Color('#A39E94')),
  rot: Color.dynamic(new Color('#C42222'), new Color('#F25C5C')),
};

// ─── Schlüssel ───

function schluessel() {
  // Ein neu eingebauter Schlüssel ersetzt den alten im Schlüsselbund.
  const letzter = Keychain.contains(KEYCHAIN + '-start') ? Keychain.get(KEYCHAIN + '-start') : null;
  if (START_KEY.startsWith('qck_') && (!Keychain.contains(KEYCHAIN) || letzter !== START_KEY)) {
    Keychain.set(KEYCHAIN, START_KEY);
    Keychain.set(KEYCHAIN + '-start', START_KEY);
  }
  return Keychain.contains(KEYCHAIN) ? Keychain.get(KEYCHAIN) : null;
}

async function schluesselAbfragen() {
  const a = new Alert();
  a.title = 'Schnellzugriff-Schlüssel';
  a.message = 'Unter Profil > Schnellzugriff in der Bibliothek erzeugen. Er beginnt mit qck_.';
  a.addSecureTextField('qck_…', '');
  a.addAction('Speichern');
  a.addCancelAction('Abbrechen');
  if ((await a.present()) === -1) return null;
  const k = a.textFieldValue(0).trim();
  if (!k.startsWith('qck_')) return null;
  Keychain.set(KEYCHAIN, k);
  return k;
}

// ─── Server ───

async function anfrage(pfad, methode = 'GET', daten = null) {
  const key = schluessel();
  if (!key) throw new Error('Kein Schlüssel hinterlegt. Skript in Scriptable einmal starten.');
  const req = new Request(SERVER.replace(/\/$/, '') + pfad);
  req.method = methode;
  req.timeoutInterval = 20;
  // Kopfzeilen erst vollständig bauen, dann zuweisen: Scriptable übernimmt spätere
  // Änderungen an req.headers nicht (sonst fehlt Content-Type und der Server antwortet 415).
  const kopf = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
  if (daten) {
    kopf['Content-Type'] = 'application/json';
    req.body = JSON.stringify(daten);
  }
  req.headers = kopf;
  let json = null;
  try {
    json = await req.loadJSON();
  } catch {
    // Leere Antwort (z. B. 401) ist kein JSON.
  }
  const status = req.response ? req.response.statusCode : 0;
  if (status === 401) throw new Error('Schlüssel ungültig oder widerrufen.');
  if (status === 429) throw new Error((json && json.message) || 'Zu viele Anfragen, bitte später erneut.');
  if (status < 200 || status >= 300) {
    throw new Error((json && json.message) || `Server antwortet mit ${status || 'keiner Verbindung'}.`);
  }
  return json;
}

// ─── Aktionen ───

async function melden(titel, text) {
  if (config.runsInApp) {
    const a = new Alert();
    a.title = titel;
    a.message = text;
    a.addAction('OK');
    await a.present();
  } else {
    const n = new Notification();
    n.title = titel;
    n.body = text;
    await n.schedule();
  }
}

async function seitenEintragen(anzahl) {
  const r = await anfrage('/api/quick/seiten', 'POST', { seiten: anzahl });
  await melden(`+${r.eingetragen} Seiten`, `Heute gelesen: ${r.heute} Seiten.`);
}

async function andereSeitenzahl() {
  const a = new Alert();
  a.title = 'Seiten für heute';
  a.addTextField('Seiten', String(SEITEN));
  a.addAction('Eintragen');
  a.addCancelAction('Abbrechen');
  if ((await a.present()) === -1) return;
  const n = parseInt(a.textFieldValue(0), 10);
  if (!(n > 0)) return melden('Nicht eingetragen', 'Bitte eine Zahl größer als 0 eingeben.');
  await seitenEintragen(n);
}

async function buchHinzufuegen() {
  const a = new Alert();
  a.title = 'Buch hinzufügen';
  a.message = 'Titel oder ISBN. Bei einer ISBN werden die Daten automatisch gesucht.';
  a.addTextField('Titel oder ISBN', '');
  a.addTextField('Autor (optional)', '');
  a.addAction('Gedruckt im Besitz');
  a.addAction('E-Book im Besitz');
  a.addAction('Auf die Wunschliste');
  a.addCancelAction('Abbrechen');
  const wahl = await a.present();
  if (wahl === -1) return;
  const eingabe = a.textFieldValue(0).trim();
  if (!eingabe) return melden('Nicht angelegt', 'Bitte einen Titel oder eine ISBN eingeben.');
  const besitz = ['physical', 'digital', 'wunschliste'][wahl];
  const r = await anfrage('/api/quick/buch', 'POST', {
    eingabe,
    autor: a.textFieldValue(1).trim() || null,
    besitz,
  });
  if (!r.angelegt) {
    await melden('Schon vorhanden', `„${r.titel}“ steht bereits in deiner Bibliothek.`);
    return;
  }
  const wo = r.wunschliste ? 'Auf der Wunschliste' : 'In der Bibliothek';
  const autor = r.autor ? ` von ${r.autor}` : '';
  await melden('Buch angelegt', `${wo}: „${r.titel}“${autor}.`);
}

async function menue() {
  const a = new Alert();
  a.title = 'Bibliothek';
  a.addAction(`+${SEITEN} Seiten für heute`);
  a.addAction('Andere Seitenzahl …');
  a.addAction('Buch hinzufügen');
  a.addAction('Schlüssel ändern');
  a.addCancelAction('Abbrechen');
  switch (await a.present()) {
    case 0: return seitenEintragen(SEITEN);
    case 1: return andereSeitenzahl();
    case 2: return buchHinzufuegen();
    case 3: return schluesselAbfragen();
    default: return null;
  }
}

// ─── Widget ───

function aktionsUrl(aktion) {
  return `scriptable:///run/${encodeURIComponent(Script.name())}?aktion=${aktion}`;
}

function text(stack, inhalt, groesse, farbe, fett = false) {
  const t = stack.addText(inhalt);
  t.font = fett ? Font.boldSystemFont(groesse) : Font.systemFont(groesse);
  t.textColor = farbe;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.7;
  return t;
}

function knopf(stack, beschriftung, aktion, hervorgehoben) {
  const k = stack.addStack();
  k.layoutHorizontally();
  k.centerAlignContent();
  k.setPadding(9, 10, 9, 10);
  k.cornerRadius = 8;
  k.backgroundColor = hervorgehoben ? FARBE.tinte : FARBE.flaeche;
  k.url = aktionsUrl(aktion);
  k.addSpacer();
  text(k, beschriftung, 13, hervorgehoben ? FARBE.papier : FARBE.tinte, true);
  k.addSpacer();
  return k;
}

async function widgetBauen() {
  const w = new ListWidget();
  w.backgroundColor = FARBE.papier;
  w.setPadding(14, 14, 14, 14);
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);

  let d = null;
  let fehler = null;
  try {
    d = await anfrage('/api/quick');
  } catch (e) {
    fehler = e.message;
  }

  const kopf = w.addStack();
  kopf.layoutHorizontally();
  kopf.centerAlignContent();
  text(kopf, 'BIBLIOTHEK', 11, FARBE.rot, true);
  kopf.addSpacer();
  if (d && d.lesestraehne) text(kopf, `Streak ${d.lesestraehne.aktuell} T.`, 11, FARBE.grau);
  w.addSpacer(6);

  if (fehler) {
    const t = text(w, fehler, 12, FARBE.grau);
    t.lineLimit = 3;
  } else {
    const zeile = w.addStack();
    zeile.layoutHorizontally();
    zeile.bottomAlignContent();
    text(zeile, String(d.heute.seiten), 30, FARBE.tinte, true);
    zeile.addSpacer(6);
    text(zeile, 'Seiten heute', 12, FARBE.grau);
    if (d.aktuell && d.aktuell.titel) {
      w.addSpacer(2);
      text(w, d.aktuell.titel, 12, FARBE.grau);
    }
  }

  w.addSpacer();

  if (config.widgetFamily === 'small') {
    // Kleine Widgets kennen nur ein Ziel: das Menü.
    w.url = aktionsUrl('menue');
    text(w, 'Tippen für Aktionen', 11, FARBE.grau);
  } else {
    const leiste = w.addStack();
    leiste.layoutHorizontally();
    knopf(leiste, `+${SEITEN} Seiten`, 'seiten', true);
    leiste.addSpacer(8);
    knopf(leiste, 'Schnell hinzufügen', 'buch', false);
  }
  return w;
}

// ─── Start ───

async function main() {
  if (config.runsInWidget) {
    Script.setWidget(await widgetBauen());
    return;
  }
  if (!schluessel() && !(await schluesselAbfragen())) return;
  const aktion = (args.queryParameters || {}).aktion;
  try {
    if (aktion === 'seiten') await seitenEintragen(SEITEN);
    else if (aktion === 'buch') await buchHinzufuegen();
    else if (aktion === 'vorschau') await (await widgetBauen()).presentMedium();
    else await menue();
  } catch (e) {
    await melden('Fehler', e.message);
  }
}

await main();
Script.complete();
