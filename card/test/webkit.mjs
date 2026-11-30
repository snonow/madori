// Safari engine check: the standalone page (?demo) must load in WebKit, desktop and iPhone profile, with no page error and a lit canvas.
// Run under: flock /tmp/madori-browser.lock npm run test:webkit   (WEBKIT_PATH optional). Logs a draw-rate sample per profile.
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
    const png = PNG.sync.read(await page.screenshot()); // the composited page: a black WebGL canvas shows as black here
    let lit = 0;
    for (let i = 0; i < png.data.length; i += 4) if (png.data[i] + png.data[i + 1] + png.data[i + 2] > 60) lit++;
    const share = lit / (png.data.length / 4);
    // rendering is on demand: a resize event draws one frame, so this counts draws per second for 3 s
    const fps = await page.evaluate(() => new Promise((ok) => { let n = 0; const t0 = performance.now(); const f = () => { dispatchEvent(new Event('resize')); n++; performance.now() - t0 < 3000 ? requestAnimationFrame(f) : ok(n / 3); }; f(); }));
    console.log(`webkit ${name}: lit pixels ${(share * 100).toFixed(1)}%, draws/s ${fps.toFixed(1)}`);
    assert.deepEqual(errors, [], `${name}: page error`);
    assert.ok(share > 0.05, `${name}: the canvas is black`);
    await ctx.close();
  }
  console.log('webkit ok');
} catch (e) { failed = e; } finally { await close(); }
if (failed) { console.error(failed); process.exit(1); }
