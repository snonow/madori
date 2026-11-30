// Headless check on the real engine: the lab page mounts, a hotspot tap opens the sheet, a brightness change reaches the lamp, a scene runs.
// Run under: flock /tmp/madori-browser.lock npm run test:e2e   (CHROME_PATH optional)
import assert from 'node:assert/strict';
import { start } from './serve.mjs';

const { url, browser, close } = await start();
let failed;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}?demo`);

  const lamp = page.getByRole('button', { name: /Living floor, on/ });
  await lamp.waitFor({ timeout: 90000 });
  assert.equal(await page.getByRole('dialog').count(), 0, 'sheet starts closed');
  assert.ok(await page.evaluate(() => window.madoriReady), 'engine is up');

  await lamp.click();
  const sheet = page.getByRole('dialog', { name: 'Living floor' });
  await sheet.waitFor();

  await sheet.getByRole('switch').click();
  await page.getByRole('button', { name: /Living floor, off/ }).waitFor();
  assert.equal(await page.evaluate(() => window.madori.lights.find((l) => l.id === 'living_floor').on), false, 'the engine got the light off');

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('madori-view').shadowRoot.querySelector('.sheet'));

  await page.getByRole('button', { name: 'Bright' }).click(); // the scene turns the lamps back on
  await page.getByRole('button', { name: /Living floor, on/ }).waitFor();
  assert.deepEqual(errors, []);
  console.log('e2e ok');
} catch (e) { failed = e; } finally { await close(); }
if (failed) { console.error(failed); process.exit(1); }
