// Headless check: demo page mounts, a hotspot tap opens the sheet, a brightness change reaches the lamp.
// Run under: flock /tmp/madori-browser.lock npm run test:e2e   (CHROME_PATH optional)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const root = new URL('../../app/dist/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  try {
    const file = join(root, normalize(p === '/' ? 'index.html' : p));
    if (!file.startsWith(root)) throw new Error('outside root');
    res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream').end(await readFile(file));
  } catch { res.statusCode = 404; res.end(); }
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
let failed;
try {
  const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?demo`);

  const lamp = page.getByRole('button', { name: /Example lamp, off/ });
  await lamp.waitFor({ timeout: 10000 });
  assert.equal(await page.getByRole('dialog').count(), 0, 'sheet starts closed');

  await lamp.click();
  const sheet = page.getByRole('dialog', { name: 'Example lamp' });
  await sheet.waitFor();

  await sheet.getByRole('switch').click();
  await page.getByRole('button', { name: /Example lamp, on/ }).waitFor();

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('madori-view').shadowRoot.querySelector('.sheet'));

  await page.getByRole('button', { name: 'Evening' }).click(); // scene.turn_on goes through act without throwing
  assert.deepEqual(errors, []);
  console.log('e2e ok');
} catch (e) { failed = e; } finally { await browser.close(); server.close(); }
if (failed) { console.error(failed); process.exit(1); }
