// Multi-User-Test gegen das ECHTE Backend (kein Mock): startet das Rust-Binary mit Header-Auth
// (AUTH_MODE=authelia) in einem frischen Datenverzeichnis. Zwei Nutzer entstehen allein durch
// verschiedene `Remote-User`-Header. Aufruf: `npm run test:multiuser` (setzt `cargo` voraus).
import { defineConfig } from 'playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = Number(process.env.MULTIUSER_PORT || 4180);
const dataDir = process.env.MULTIUSER_DATA_DIR || mkdtempSync(join(tmpdir(), 'bibliothek-mu-'));
const cmd = process.env.MULTIUSER_BIN
  ? process.env.MULTIUSER_BIN
  : 'cargo run --locked --quiet --manifest-path ../../Cargo.toml';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.multiuser\.mjs/,
  timeout: 30_000,
  workers: 1, // geteilter Server und geteilte Datenbank
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: cmd,
    url: `http://127.0.0.1:${port}/api/health`,
    timeout: 600_000, // erster Build kann dauern
    reuseExistingServer: false,
    env: {
      DATA_DIR: dataDir,
      BIND_ADDR: `127.0.0.1:${port}`,
      AUTH_MODE: 'authelia',
      ADMIN_USER: 'anna',
      // Der Test spricht direkt lokal (Loopback) mit dem Server und setzt Remote-User selbst.
      TRUSTED_PROXIES: '127.0.0.1/32,::1/128',
      RUST_LOG: 'warn',
    },
  },
});
