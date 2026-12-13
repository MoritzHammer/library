import { test, expect } from 'playwright/test';
import { mockApi } from './mock-api.mjs';

const L_BITS = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G_BITS = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R_BITS = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

function encodeEan13(code) {
  const d = [...code].map(Number);
  const pat = PARITY[d[0]];
  let bits = '101';
  for (let i = 0; i < 6; i += 1) {
    bits += pat[i] === 'L' ? L_BITS[d[i + 1]] : G_BITS[d[i + 1]];
  }
  bits += '01010';
  for (let i = 0; i < 6; i += 1) {
    bits += R_BITS[d[i + 7]];
  }
  bits += '101';
  return bits;
}

test.describe('ISBN-Barcode-Scanner Software-Fallback (T22)', () => {
  test('erkennt ISBN per Live-Kamera und Foto-Upload ohne native BarcodeDetector-API', async ({ page }, testInfo) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await mockApi(page);
    await page.route('**/api/search/isbn/*', (route) => {
      const code = route.request().url().split('/').pop();
      return route.fulfill({
        json: [
          {
            title: `Testbuch ${code}`,
            authors: ['Ada Lovelace'],
            isbn13: code,
            published_date: '2024',
          },
        ],
      });
    });

    const liveMods = encodeEan13('9783161484100');
    await page.addInitScript(({ mods }) => {
      try {
        delete window.BarcodeDetector;
      } catch {
        Object.defineProperty(window, 'BarcodeDetector', { value: undefined, configurable: true });
      }
      const fakeStream = () => {
        const c = document.createElement('canvas');
        c.width = 640;
        c.height = 480;
        const ctx = c.getContext('2d');
        const drawBarcode = () => {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, c.width, c.height);
          const modW = 3;
          const totalW = mods.length * modW;
          const startX = Math.round((c.width - totalW) / 2);
          ctx.fillStyle = '#111111';
          for (let i = 0; i < mods.length; i += 1) {
            if (mods[i] === '1') ctx.fillRect(startX + i * modW, 170, modW, 140);
          }
        };
        drawBarcode();
        const timer = window.setInterval(drawBarcode, 120);
        const stream = c.captureStream(15);
        for (const track of stream.getTracks()) {
          const origStop = track.stop.bind(track);
          track.stop = () => {
            window.clearInterval(timer);
            origStop();
          };
        }
        return stream;
      };
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          getUserMedia: async () => fakeStream(),
        },
        configurable: true,
      });
    }, { mods: liveMods });

    await page.goto('/app#/');
    if (testInfo.project.name.startsWith('mobile')) {
      await page.locator('#menu-btn').click();
      await page.locator('#btn-open-scan-mob').click();
    } else {
      await page.locator('#btn-open-add').click();
      await page.locator('[data-atab="scan"]').click();
    }

    await expect(page.locator('#scan-status')).toContainText('Software-Decoder');
    await expect(page.locator('#scan-results')).toContainText('Testbuch 9783161484100', { timeout: 10000 });

    // Foto-Scan ohne BarcodeDetector (leicht gedrehter Barcode 9791090636071).
    const photoMods = encodeEan13('9791090636071');
    const dataUrl = await page.evaluate((mods) => {
      const c = document.createElement('canvas');
      c.width = 720;
      c.height = 540;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#f8f8f8';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.save();
      ctx.translate(360, 270);
      ctx.rotate((-10 * Math.PI) / 180);
      const modW = 3.5;
      const startX = -(mods.length * modW) / 2;
      ctx.fillStyle = '#101010';
      for (let i = 0; i < mods.length; i += 1) {
        if (mods[i] === '1') ctx.fillRect(startX + i * modW, -60, modW, 120);
      }
      ctx.restore();
      return c.toDataURL('image/png');
    }, photoMods);

    const pngBase64 = dataUrl.split(',')[1];
    await page.locator('#scan-photo-input').setInputFiles({
      name: 'isbn-photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from(pngBase64, 'base64'),
    });

    await expect(page.locator('#scan-status')).toContainText('Software-Decoder');
    await expect(page.locator('#scan-status')).toContainText('9791090636071');
    await expect(page.locator('#scan-results')).toContainText('Testbuch 9791090636071', { timeout: 10000 });

    expect(errors).toEqual([]);
  });
});
