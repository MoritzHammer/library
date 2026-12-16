// Tests gegen das ECHTE Rust-Binary (ohne Mock): startet es mit temporärem DATA_DIR und
// AUTH_MODE=none. Aufruf: `npm run test:real`. Ohne gebautes Binary startet `cargo run`;
// mit REAL_BIN=/pfad/zum/binary wird dieses direkt gestartet.
import { defineConfig } from 'playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = Number(process.env.REAL_PORT || 4190);
const dataDir = process.env.REAL_DATA_DIR || mkdtempSync(join(tmpdir(), 'bibliothek-real-'));
const cmd = process.env.REAL_BIN || 'cargo run --locked --quiet --manifest-path ../../Cargo.toml';

export default defineConfig({
  testDir: '.',
  testMatch: /reader-text-real\.spec\.mjs/,
  timeout: 30_000,
  workers: 1, // geteilter Server und geteilte Datenbank
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    serviceWorkers: 'block',
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    viewport: { width: 1280, height: 900 },
  },
  webServer: {
    command: cmd,
    url: `http://127.0.0.1:${port}/api/health`,
    timeout: 600_000, // erster Build kann dauern
    reuseExistingServer: false,
    env: {
      DATA_DIR: dataDir,
      BIND_ADDR: `127.0.0.1:${port}`,
      AUTH_MODE: 'none',
      RUST_LOG: 'warn',
    },
  },
});
