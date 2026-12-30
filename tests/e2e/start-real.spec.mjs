// Startzeit am echten Programm: erster Start und wieder öffnen, mit Wartezeit je Anfrage wie im Mobilfunk.
// Läuft in der CI mit „npm run test:start“, lokal auch mit „npm run test:real“.
import { expect, test } from 'playwright/test';
import { startTests } from './start.mjs';

// In „npm test“ antwortet nur ein nachgebauter Server ohne API, dort gibt es nichts zu messen.
test.skip(!process.env.REAL_BINARY, 'nur am echten Programm');

startTests(test, expect, {
  path: '/app',
  ready: (page) => page.locator('#overview-head-meta'),
  // Weiter als im Kit: Stand vom 30.12.2026 waren 146 und 124 Anfragen. Enger stellen, sobald der Start die Dateien aus dem Speicher nimmt.
  limits: { first: { ms: 4500, requests: 180, kb: 800 }, again: { ms: 4500, requests: 140 } },
});
