// Startzeit am echten Programm: erster Start und wieder öffnen, mit Wartezeit je Anfrage wie im Mobilfunk.
// Läuft in der CI mit „npm run test:start“, lokal auch mit „npm run test:real“.
import { expect, test } from 'playwright/test';
import { startTests } from './start.mjs';

// In „npm test“ antwortet nur ein nachgebauter Server ohne API, dort gibt es nichts zu messen.
test.skip(!process.env.REAL_BINARY, 'nur am echten Programm');

startTests(test, expect, {
  path: '/app',
  ready: (page) => page.locator('#overview-head-meta'),
  // Der erste Start ist weiter als im Kit: Die Oberfläche besteht aus rund 100 einzelnen Dateien.
  limits: { first: { ms: 4500, requests: 180, kb: 800 } },
  apiExpired: 401,
});
