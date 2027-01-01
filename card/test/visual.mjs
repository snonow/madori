// Visual regression: 4 fixed views and times of the lab page against card/test/ref/*.png (SwiftShader, post-processing off, pixel ratio 1).
// A differing pixel share above LIMIT fails and writes <name>.diff.png to card/test/out/ (CI uploads it).
// Update the references after a deliberate change: UPDATE=1 npm run test:visual. Run under flock /tmp/madori-browser.lock.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { start } from './serve.mjs';

const LIMIT = 0.01; // share of pixels allowed to differ (per-pixel colour threshold 0.04 absorbs rasteriser noise)
const dir = new URL('./', import.meta.url).pathname;
mkdirSync(`${dir}ref`, { recursive: true });
mkdirSync(`${dir}out`, { recursive: true });

const { url, browser, close } = await start();
let bad = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  // the sun of the sample flat (Lyon) on 1 December: dusk (style A), noon, night (style C); and a room zoomed in at dusk
  const shots = { evening: ['15:55', 'Overview'], day: ['11:30', 'Overview'], night: ['21:00', 'Overview'], kitchen: ['15:55', 'Kitchen'] };
  for (const [name, [time, view]] of Object.entries(shots)) {
    await page.goto(`${url}?demo&noext&low=0&post=0&dpr=1&time=2026-12-01T${time}Z&view=${view}`);
    await page.waitForFunction(() => window.madoriReady, null, { timeout: 120000 });
    await page.waitForTimeout(500);
    const shot = await page.screenshot({ animations: 'disabled' });
    // the flat is drawn: inside the middle of its projection, few pixels are the sky (a vertical gradient: the left edge of the same row), as
    // when a second draw in one frame kept the first one's depth and the flat vanished (the old references had it)
    const bb = await page.evaluate(() => { const ps = window.madori.rooms.flatMap(({ rect: [x, y, w, d] }) => [[x, y, 0], [x + w, y + d, 0], [x + w, y, 0], [x, y + d, 0]]).map((p) => window.madori.project(p)); return [Math.min(...ps.map((p) => p.x)), Math.min(...ps.map((p) => p.y)), Math.max(...ps.map((p) => p.x)), Math.max(...ps.map((p) => p.y))]; });
    const img = PNG.sync.read(shot), at = (x, y, k) => img.data[(y * img.width + x) * 4 + k];
    let sky = 0, all = 0;
    for (let y = Math.round(bb[1] + (bb[3] - bb[1]) * 0.3); y < bb[3] - (bb[3] - bb[1]) * 0.3; y += 4) for (let x = Math.round(bb[0] + (bb[2] - bb[0]) * 0.3); x < bb[2] - (bb[2] - bb[0]) * 0.3; x += 4) {
      all++; if ([0, 1, 2].reduce((s, k) => s + Math.abs(at(x, y, k) - at(2, y, k)), 0) < 12) sky++;
    }
    assert.ok(sky / all < 0.3, `${name}: ${Math.round(sky / all * 100)}% of the middle of the flat is sky`);
    const ref = `${dir}ref/${name}.png`;
    if (process.env.UPDATE || !existsSync(ref)) { writeFileSync(ref, shot); console.log('wrote', ref); continue; }
    const a = PNG.sync.read(readFileSync(ref)), b = PNG.sync.read(shot), diff = new PNG({ width: a.width, height: a.height });
    assert.deepEqual([a.width, a.height], [b.width, b.height], `${name}: size changed`);
    const n = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold: 0.04 });
    const share = n / (a.width * a.height);
    console.log(`${name}: ${(share * 100).toFixed(3)}% differ`);
    if (share > LIMIT) { bad++; writeFileSync(`${dir}out/${name}.diff.png`, PNG.sync.write(diff)); writeFileSync(`${dir}out/${name}.png`, shot); }
  }
} finally { await close(); }
if (bad) { console.error(`${bad} view(s) differ: see card/test/out/`); process.exit(1); }
console.log('visual ok');
