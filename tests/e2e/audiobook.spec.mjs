import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';
import { appBooks } from './fixtures.mjs';

// Hörbuch (#/hoeren): Text aufteilen, erzeugen, speichern, abspielen. Die Stimme selbst (rund 95 MB) ist
// durch einen Worker ersetzt, der kurze Stille liefert; Ablauf, Speicher und Player sind echt.

const BOOK = appBooks[0].id;
const FILE = 'f1';
const CHAPTERS = [
  '<h1>Eins</h1><p>Der erste Satz. Der zweite Satz.</p>',
  '<img src="bild.png" alt="">',
  '<h1>Drei</h1><p>Noch ein Satz.</p>',
];

const FAKE_WORKER = `
const wav = (seconds) => {
  const n = 8000 * seconds; const b = new Uint8Array(44 + n).fill(128, 44); const v = new DataView(b.buffer);
  const t = (at, s) => [...s].forEach((c, i) => { b[at + i] = c.charCodeAt(0); });
  t(0, 'RIFF'); v.setUint32(4, 36 + n, true); t(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true);
  v.setUint16(34, 8, true); t(36, 'data'); v.setUint32(40, n, true); return b.buffer;
};
self.onmessage = ({ data }) => {
  const text = JSON.stringify(data.sentences || '');
  if (data.type === 'init') self.postMessage({ id: data.id, ok: true });
  else if (text.includes('KAPUTT')) self.postMessage({ id: data.id, ok: false, message: 'Test-Fehler' });
  else setTimeout(() => self.postMessage({ id: data.id, ok: true, result: { buffer: wav(2), seconds: 2 } }), 50);
};`;

async function mockAudiobook(page, chapters = CHAPTERS, reading = {}) {
  await mockApi(page);
  await page.route(`**/api/books/${BOOK}`, (route) => route.fulfill({
    json: { ...appBooks[0], current_chapter: 0, current_page: null, ...reading, files: [{ id: FILE, format: 'epub' }] },
  }));
  await page.route(`**/api/books/${BOOK}/files/${FILE}/toc`, (route) => route.fulfill({
    json: { total_chapters: chapters.length, chapters: chapters.map((_, i) => ({ index: i, title: `Kapitel ${i + 1}` })) },
  }));
  await page.route(new RegExp(`/api/books/${BOOK}/files/${FILE}/chapter/(\\d+)$`), (route) => {
    const idx = Number(route.request().url().match(/chapter\/(\d+)$/)[1]);
    return route.fulfill({ json: { index: idx, total_chapters: chapters.length, html: chapters[idx] } });
  });
  let asked = 0;
  await page.route('**/api/speech/*/prepare', (route) => {
    asked += 1; // beim ersten Mal lädt der Server noch
    return route.fulfill({ json: { state: asked > 1 ? 'ready' : 'loading', voice: 'stimme.onnx', files: [{ name: 'stimme.onnx', bytes: 4 }] } });
  });
  await page.route('**/api/speech/stimme.onnx', (route) => route.fulfill({ body: 'abcd', contentType: 'application/octet-stream' }));
  await page.route('**/js/audiobook-worker.js', (route) => route.fulfill({ body: FAKE_WORKER, contentType: 'text/javascript' }));
  await page.goto(`/app#/hoeren/${BOOK}/${FILE}`);
  await expect(page.locator('#ab-play')).toBeVisible();
}

test('Text wird in ganze Sätze geteilt, Abkürzungen und Daten bleiben zusammen', async ({ page }) => {
  await mockApi(page);
  await page.goto('/app');
  const { sentences, parts, long } = await page.evaluate(async () => {
    const m = await import('/js/audiobook-text.js');
    return {
      sentences: m.splitSentences('Am 24. Dezember kam Dr. Meier. „Komm!“ rief er. „Wohin?“, fragte sie. Zu Hause?! Ja … Gut.'),
      parts: m.chapterParts('<h1>Ti\u00ADtel</h1><p>Ein Satz<sup><a href="#n1">1</a></sup>.</p><script>x</script><p>***</p>'),
      long: m.splitSentences(`${'Wort '.repeat(200)}Ende.`).map((s) => s.length),
    };
  });
  expect(sentences).toEqual([
    'Am 24. Dezember kam Dr. Meier.', '„Komm!“ rief er.', '„Wohin?“, fragte sie.', 'Zu Hause?!', 'Ja …', 'Gut.',
  ]);
  expect(parts).toEqual([[{ text: 'Titel', pause: 1 }, { text: 'Ein Satz.', pause: 0.6 }]]);
  expect(Math.max(...long)).toBeLessThanOrEqual(300);
});

test('Abspielen erzeugt das Kapitel, überspringt leere Kapitel und läuft weiter', async ({ page }) => {
  await mockAudiobook(page);
  await page.locator('#ab-play').click();
  await expect(page.locator('#ab-play')).toHaveText('Pause');
  await expect(page.locator('#ab-dur')).toHaveText('0:02', { timeout: 10_000 });
  await expect(page.locator('#ab-chapter')).toHaveValue('2', { timeout: 10_000 });
  await expect(page.locator('#ab-play')).toHaveText('Abspielen', { timeout: 10_000 }); // Buch zu Ende
});

test('Ganzes Buch herunterladen, nach dem Neuladen ohne Netz da, dann löschen', async ({ page }) => {
  await mockAudiobook(page);
  await page.locator('#ab-save').click();
  await expect(page.locator('#ab-saved')).toContainText('Das ganze Buch ist auf diesem Gerät', { timeout: 10_000 });
  await expect(page.locator('#ab-save')).toBeHidden();

  await page.route(`**/api/books/${BOOK}**`, (route) => route.abort());
  await page.route('**/api/speech/**', (route) => route.abort());
  await page.reload();
  await expect(page.locator('#ab-saved')).toContainText('Das ganze Buch ist auf diesem Gerät');
  await page.locator('#ab-play').click();
  await expect(page.locator('#ab-pos')).toHaveText('0:01', { timeout: 10_000 });

  await page.locator('#ab-remove').click();
  await page.getByRole('button', { name: 'Audio löschen' }).last().click();
  await expect(page.locator('#ab-saved')).toContainText('0 von 3 Kapiteln');
});

test('Beginnt beim Kapitel der eingetragenen Buchseite', async ({ page }) => {
  await mockAudiobook(page, CHAPTERS, { page_count: 300, current_page: 250 });
  await expect(page.locator('#ab-chapter')).toHaveValue('2');
});

test('Fehler beim Erzeugen wird angezeigt, fertige Kapitel bleiben', async ({ page }) => {
  await mockAudiobook(page, [CHAPTERS[0], '<p>KAPUTT ist dieser Satz.</p>']);
  await page.locator('#ab-save').click();
  await expect(page.locator('#ab-work')).toHaveText('Test-Fehler', { timeout: 10_000 });
  await expect(page.locator('#ab-saved')).toContainText('1 von 2 Kapiteln');
  await expect(page.locator('#ab-save')).toHaveText('Weiter herunterladen');
});

test('Start ohne Verbindung zeigt die Hörbücher auf diesem Gerät', async ({ page }) => {
  await mockAudiobook(page);
  await page.locator('#ab-save').click();
  await expect(page.locator('#ab-saved')).toContainText('Das ganze Buch', { timeout: 10_000 });
  await page.route('**/api/**', (route) => route.abort());
  await page.goto('/app#/');
  await page.reload();
  await page.getByRole('link', { name: appBooks[0].title }).click();
  await expect(page.locator('#ab-saved')).toContainText('Das ganze Buch');
});
