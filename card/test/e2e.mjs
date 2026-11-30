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

  // security (docs/security-review.md): a lamp id from the glb is text, never markup (F2)
  await page.goto(`${url}?demo&debug`);
  await page.waitForFunction(() => window.madoriDebug);
  await page.evaluate(() => {
    document.querySelectorAll('div[style*=fixed]').forEach((d) => d.remove());
    window.madoriDebug({ post: false, setLight() {}, setPost() {}, lights: [{ id: '<img src=x onerror="window.pwned=1">', level: 1, lamp: true, rgb: { getHexString: () => 'ffffff' } }] });
  });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.pwned), undefined, 'the lamp id ran as markup');
  assert.ok(await page.getByText('<img src=x', { exact: false }).count(), 'the lamp id is shown as text');

  // ?glb= is a same-origin path (F2): another host is never asked, the sample flat shows instead
  const asked = [];
  page.on('request', (r) => asked.push(r.url()));
  await page.goto(`${url}?demo&noext&glb=https://evil.example/x.glb`);
  await page.waitForFunction(() => window.madoriReady, null, { timeout: 90000 });
  assert.ok(!asked.some((u) => new URL(u).hostname === 'evil.example'), 'a cross-origin glb was requested');

  // an address in the page address is shown, not followed, and not stored before a login worked (F3)
  await page.goto(`${url}?hass=https://attacker.example`);
  const connect = page.getByRole('button', { name: 'Connect to attacker.example' });
  await connect.waitFor();
  assert.equal(new URL(page.url()).origin, new URL(url).origin, 'the page left for the address on its own');
  assert.equal(await page.evaluate(() => localStorage.getItem('madori.hass')), null, 'the address was stored before a login');
  assert.ok(!asked.some((u) => new URL(u).hostname === 'attacker.example'), 'the address was contacted on its own');

  // the least policy that works (F1): the KTX2 transcoder (Emscripten embind) calls `new Function`, so 'wasm-unsafe-eval' alone does not do, 'unsafe-eval' stays.
  // The lab page is one file, hence the inline allowances. Set NARROW=1 to see the transcoder fail without it.
  const csp = `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'${process.env.NARROW ? '' : " 'unsafe-eval'"}; worker-src blob:; connect-src 'self' data: blob:; img-src 'self' data: blob:; style-src 'unsafe-inline'`;
  const strict = await browser.newPage({ viewport: { width: 800, height: 500 } });
  const violations = [];
  strict.on('console', (m) => /Content Security Policy|EvalError|unsafe-eval/.test(m.text()) && violations.push(m.text()));
  strict.on('pageerror', (e) => violations.push(e.message));
  await strict.route((u) => u.pathname === '/', async (route) => {
    const body = (await (await route.fetch()).text()).replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`);
    await route.fulfill({ status: 200, contentType: 'text/html', body });
  });
  await strict.goto(`${url}?demo&noext`);
  await strict.waitForFunction(() => window.madoriReady, null, { timeout: 90000 });
  assert.deepEqual(violations, [], 'the viewer broke under the strict CSP');
  console.log('e2e ok');
} catch (e) { failed = e; } finally { await close(); }
if (failed) { console.error(failed); process.exit(1); }
