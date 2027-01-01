import { test, expect } from 'playwright/test';
import { designTests } from '../../kit/design.mjs';
import { mockApi } from './mock-api.mjs';

// Messbare Regeln aus kit/RULES.md auf allen Hauptseiten, von 320 bis 1440 px, Tag und Nacht.
const VIEWS = ['dashboard', '', 'discover', 'quotes', 'stats', 'tagebuch', 'teilen', 'mehr', 'top', 'settings/darstellung', 'settings/bibliothek', 'settings/geraete'];

// Seiten, deren Antworten sonst nur ihr eigener Test liefert: hier zählt der leere Zustand.
const EMPTY = ['quotes/categories', 'diary', 'top-ten**', 'shelf-shares**', 'quality/issues'];
async function prepare(page) {
  await mockApi(page, { unknown: [] });
  for (const path of EMPTY) await page.route(`**/api/${path}`, (route) => route.fulfill({ json: [] }));
}

test.skip(({ isMobile }) => isMobile, 'Größen und Eingabeart setzt designTests selbst');
designTests(test, expect, VIEWS.map((v) => `app#/${v}`), { prepare });
