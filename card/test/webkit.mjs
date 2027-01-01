// Safari engine check: the standalone page (?demo) must load in WebKit, desktop and iPhone profile, with no page error and a lit 3D canvas.
// Run under: flock /tmp/madori-browser.lock npm run test:webkit   (WEBKIT_PATH optional). Logs a draw-rate sample per profile.
// BLACK=1 paints the canvas black before the check, to prove the check fails on a black canvas.
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { webkit, devices } from 'playwright-core';
import { start } from './serve.mjs';

const { url, browser, close } = await start(webkit);
let failed;
try {
  for (const [name, opts] of [['desktop', { viewport: { width: 1280, height: 720 } }], ['iPhone 15', devices['iPhone 15']]]) {
    const ctx = await browser.newContext(opts), page = await ctx.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && console.log(name, 'console.error:', m.text()));
    await page.goto(`${url}?demo&nointro`);
    await page.waitForFunction(() => window.madoriReady, null, { timeout: 120000 });
    await page.waitForTimeout(2000);
    assert.deepEqual(errors, [], `${name}: page error`);
    // the card shows role=alert when the engine threw, e.g. its own black-first-frame check (engine/src/viewer.js)
    assert.equal(await page.locator('[role=alert]').count(), 0, `${name}: the card shows an error`);
    const canvas = page.locator('canvas').first(); // the 3D canvas only; the locator pierces the card's shadow root
    if (process.env.BLACK) await canvas.evaluate((c) => { c.style.filter = 'brightness(0)'; });
    const png = PNG.sync.read(await canvas.screenshot());
    let lit = 0, sum = 0, sum2 = 0;
    const n = png.data.length / 4;
    for (let i = 0; i < png.data.length; i += 4) {
      const y = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2];
      if (y > 20) lit++;
      sum += y; sum2 += y * y;
    }
    const share = lit / n, sd = Math.sqrt(sum2 / n - (sum / n) ** 2);
    // rendering is on demand: a resize event draws one frame, so this counts draws per second for 3 s
    const fps = await page.evaluate(() => new Promise((ok) => { let k = 0; const t0 = performance.now(); const f = () => { dispatchEvent(new Event('resize')); k++; performance.now() - t0 < 3000 ? requestAnimationFrame(f) : ok(k / 3); }; f(); }));
    console.log(`webkit ${name}: canvas ${png.width}x${png.height}, lit ${(share * 100).toFixed(1)}%, luminance sd ${sd.toFixed(1)}, draws/s ${fps.toFixed(1)}`);
    assert.ok(share > 0.2 && sd > 8, `${name}: the canvas is black or flat`);
    await ctx.close();
  }
  console.log('webkit ok');
} catch (e) { failed = e; } finally { await close(); }
if (failed) { console.error(failed); process.exit(1); }
