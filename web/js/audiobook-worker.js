// Sprachausgabe im Hintergrund: Text -> Laute (espeak-ng) -> Ton (Piper-Stimme) -> MP3.
// Klassischer Worker, weil die eingebundenen Dateien keine Module sind. Alles rechnet auf dem Gerät,
// der Server liefert nur die Dateien unter /api/speech/ aus.
/* global ort, createPiperPhonemize, lamejs */

const BASE = '/api/speech/';
const SAMPLE_RATE = 22050; // gilt für alle Piper-Stimmen der Stufe „medium“
const MP3_KBPS = 40;
const MP3_BLOCK = 1152;
const SCALES = [0.667, 1, 0.8]; // Vorgaben der Stimmen: Klangvariation, Tempo, Lautdauer
const START_SILENCE_S = 0.05;

let session = null;
let phonemizer = null;
let espeakVoice = 'de';
let phonemeLine = null;

async function loadPhonemizer() {
  phonemizer = await createPiperPhonemize({
    locateFile: (name) => `${BASE}${name}`,
    print: (line) => { phonemeLine = line; },
    printErr: () => {},
  });
}

async function init({ voiceFile, espeak }) {
  importScripts(`${BASE}ort.wasm.min.js`, `${BASE}piper_phonemize.js`, `${BASE}lamejs.iife.js`);
  ort.env.wasm.numThreads = 1; // mehr Threads brauchen Header, die eingebettete Inhalte sperren
  ort.env.wasm.wasmPaths = {
    mjs: new URL(`${BASE}ort-wasm-simd-threaded.mjs`, self.location.origin).href,
    wasm: new URL(`${BASE}ort-wasm-simd-threaded.wasm`, self.location.origin).href,
  };
  espeakVoice = espeak;
  const resp = await fetch(`${BASE}${voiceFile}`); // kit-ok: Worker lädt die Stimme als Binärdatei
  if (!resp.ok) throw new Error('Die Stimme konnte nicht geladen werden.');
  session = await ort.InferenceSession.create(await resp.arrayBuffer(), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  await loadPhonemizer();
}

function phonemeIds(text) {
  phonemeLine = null;
  phonemizer.callMain(['-l', espeakVoice, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  return phonemeLine ? JSON.parse(phonemeLine).phoneme_ids : [];
}

async function speak(text) {
  const ids = phonemeIds(text);
  if (ids.length < 4) return new Float32Array(0); // nur Satzzeichen
  const result = await session.run({
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from(SCALES), [3]),
  });
  const samples = result.output.data.slice();
  result.output.dispose();
  return samples;
}

/** Sammelt Ton und gibt fertige MP3-Stücke zurück; ganze Blöcke, damit der Encoder nicht auffüllt. */
function mp3Writer() {
  const encoder = new lamejs.Mp3Encoder(1, SAMPLE_RATE, MP3_KBPS);
  const chunks = [];
  let rest = new Int16Array(0);
  let samples = 0;
  const push = (bytes) => { if (bytes.length) chunks.push(new Uint8Array(bytes)); };
  return {
    add(pcm) {
      samples += pcm.length;
      const joined = new Int16Array(rest.length + pcm.length);
      joined.set(rest);
      joined.set(pcm, rest.length);
      let at = 0;
      for (; at + MP3_BLOCK <= joined.length; at += MP3_BLOCK) push(encoder.encodeBuffer(joined.subarray(at, at + MP3_BLOCK)));
      rest = joined.slice(at);
    },
    finish() {
      if (rest.length) push(encoder.encodeBuffer(rest));
      push(encoder.flush());
      const buffer = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
      let at = 0;
      for (const chunk of chunks) {
        buffer.set(chunk, at);
        at += chunk.length;
      }
      return { buffer: buffer.buffer, seconds: samples / SAMPLE_RATE };
    },
  };
}

function toInt16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) out[i] = Math.max(-1, Math.min(1, samples[i])) * 32767;
  return out;
}

const silence = (seconds) => new Int16Array(Math.round(seconds * SAMPLE_RATE));

async function renderPart(sentences) {
  const writer = mp3Writer();
  writer.add(silence(START_SILENCE_S));
  for (const { text, pause } of sentences) {
    writer.add(toInt16(await speak(text)));
    writer.add(silence(pause));
  }
  return writer.finish();
}

async function handle(data) {
  try {
    const result = data.type === 'init' ? await init(data) : await renderPart(data.sentences);
    self.postMessage({ id: data.id, ok: true, result }, result ? [result.buffer] : []);
  } catch (err) {
    self.postMessage({ id: data.id, ok: false, message: err?.message || String(err) });
  }
}

// Aufträge nacheinander: Laute und Stimme vertragen keine zwei Texte gleichzeitig.
let queue = Promise.resolve();
self.onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };
