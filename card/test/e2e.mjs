// Headless check on the real engine at phone size: the overview fills the screen, a lamp's sheet, a room's sheet driving its lights, all off and a
// scene, the camera sheet, no gesture moving the camera; then the security checks.
// Run under: flock /tmp/madori-browser.lock npm run test:e2e   (CHROME_PATH optional)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { start } from './serve.mjs';

const { url, browser, close } = await start();
let failed;
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' }); // no flights: a tap lands where it was aimed
  page.setDefaultNavigationTimeout(90000); // as long as the home itself gets below: without a GPU the first frame holds "load" back
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${url}?demo&noext`);
  const engine = (f, ...a) => page.evaluate(f, ...a);

  const lamp = page.getByRole('button', { name: /Living floor, On/ });
  await lamp.waitFor({ timeout: 90000 });
  assert.equal(await page.getByRole('dialog').count(), 0, 'sheet starts closed');
  assert.ok(await engine(() => window.madoriReady), 'engine is up');

  // the overview fills the phone above the dock
  const box = await engine(() => {
    const ps = window.madori.rooms.flatMap(({ rect: [x, y, w, d] }) => [[x, y, 0], [x + w, y, 0], [x, y + d, 0], [x + w, y + d, 0]]).map((p) => window.madori.project(p));
    return { w: Math.max(...ps.map((p) => p.x)) - Math.min(...ps.map((p) => p.x)), inside: ps.every((p) => p.x >= 0 && p.x <= 390 && p.y >= 0 && p.y <= 844) };
  });
  assert.ok(box.inside && box.w > 390 * 0.75, `the overview fills the screen (${JSON.stringify(box)})`);

  // the dock shows two whole room cards on a phone, none cut in the middle of its switch
  const cards = await engine(() => { const g = document.querySelector('madori-view').shadowRoot.querySelector('.cards'), e = g.getBoundingClientRect(); return [...g.children].map((c) => c.getBoundingClientRect()).filter((c) => c.left >= e.left - 1 && c.right <= e.right + 1).length; });
  assert.ok(cards >= 2, `two whole room cards in the dock (${cards})`);

  // one lamp: its sheet, its switch
  await lamp.click();
  const sheet = page.getByRole('dialog', { name: 'Living floor', exact: true });
  await sheet.waitFor();
  await sheet.getByRole('switch').click();
  await page.getByRole('button', { name: /Living floor, Off/ }).waitFor();
  assert.equal(await engine(() => window.madori.lights.find((l) => l.id === 'living_floor').on), false, 'the engine got the light off');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('madori-view').shadowRoot.querySelector('.sheet'));

  // a room: a tap on its floor selects it, the sheet drives its lights together
  // a floor point away from the kitchen's lamp dot (a tap within 32 px of a dot is that lamp)
  const k = await engine(() => { const r = window.madori.rooms.find((x) => x.name === 'Kitchen').rect; return window.madori.project([r[0] + 40, r[1] + r[3] - 40, 0]); });
  await page.touchscreen.tap(k.x, k.y);
  const room = page.getByRole('dialog', { name: 'Kitchen', exact: true });
  await room.waitFor();
  await room.getByText('1 light', { exact: true }).waitFor({ timeout: 5000 }); // the room counts its lights
  await room.getByRole('button', { name: 'Galaxy' }).click();
  await room.getByRole('group', { name: 'Drag a lamp on the colours' }).waitFor();
  await page.waitForFunction(() => { const c = window.madori.lights.find((l) => l.id === 'kitchen_spot').rgb; return c.b > 0.9 && c.g < 0.6; }); // galaxy: violet on the only lamp
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('madori-view').shadowRoot.querySelector('.sheet'));

  // the wheel: a pin names its lamp here and on the plan; dropped on another they move as one; a lamp can be taken out again
  await engine(() => document.querySelector('madori-view').go('Living room'));
  const living = page.getByRole('dialog', { name: 'Living room', exact: true }), pins = living.locator('madori-wheel .pin'), disc = living.locator('madori-wheel .disc');
  await living.waitFor();
  await disc.scrollIntoViewIfNeeded();
  const lampRgb = (id) => engine((i) => { const c = window.madori.lights.find((l) => l.id === i).rgb; return [c.r, c.g, c.b].map((v) => +v.toFixed(2)); }, id);
  const drag = async (pin, x, y) => { // to a point of the disc, -1..1 from its centre; the finger is on the pin's body, above its tip
    const p = await pin.boundingBox(), d = await disc.boundingBox(), tip = await pin.evaluate((el) => [parseFloat(el.style.left) / 50 - 1, parseFloat(el.style.top) / 50 - 1]);
    const from = [p.x + p.width / 2, p.y + p.height * 0.45];
    await page.mouse.move(...from); await page.mouse.down();
    await page.mouse.move(from[0] + (x - tip[0]) * d.width / 2, from[1] + (y - tip[1]) * d.height / 2, { steps: 8 }); await page.mouse.up();
    await page.waitForTimeout(250);
  };
  await living.getByRole('switch', { name: 'Living floor' }).click(); // off since its own sheet: only the lit lamps are on the wheel
  await pins.nth(1).waitFor();
  assert.equal(await pins.count(), 2, 'one pin per lamp');
  await drag(living.getByRole('button', { name: 'Colour, Living floor', exact: true }), 0, 0.8);
  await living.locator('madori-wheel strong', { hasText: 'Living floor' }).waitFor();
  assert.equal(await page.locator('.lamp[data-pin] em').textContent(), 'Living floor', 'the plan names the lamp in hand');
  const ceiling = await lampRgb('living_ceiling');
  await drag(living.getByRole('button', { name: 'Colour, Living ceiling', exact: true }), 0, 0.72);
  assert.equal(await pins.count(), 1, 'dropped on the other: one pin');
  assert.deepEqual(await lampRgb('living_ceiling'), await lampRgb('living_floor'), 'and one colour');
  assert.notDeepEqual(await lampRgb('living_ceiling'), ceiling);
  await drag(pins.first(), -0.7, 0);
  assert.deepEqual(await lampRgb('living_ceiling'), await lampRgb('living_floor'), 'they move as one');
  await living.getByRole('button', { name: 'Take out Living ceiling' }).click();
  assert.equal(await pins.count(), 2, 'taken out again');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('madori-view').shadowRoot.querySelector('.sheet'));

  // a sensor: its place on the plan, what it says and its readings
  await page.getByRole('button', { name: /^Bedroom motion, / }).click();
  await page.getByRole('dialog', { name: 'Bedroom motion' }).getByText('42 lx').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Sink leak, Dry' }).waitFor();

  // the dock: all off, then a scene turns the lamps back on
  await page.getByRole('button', { name: 'All off' }).click();
  await page.waitForFunction(() => window.madori.lights.filter((l) => l.lamp).every((l) => !l.on));
  await page.getByRole('button', { name: 'Bright' }).click();
  await page.getByRole('button', { name: /Living floor, On/ }).waitFor();

  // the camera: its stream sheet (the demo's still)
  await page.getByRole('button', { name: /Camera, Living room/ }).click();
  await page.getByRole('dialog', { name: 'Living room' }).locator('img').waitFor();
  await page.keyboard.press('Escape');

  // a room card: its switch drives the room without opening anything
  const card = page.getByRole('group', { name: 'Rooms' }).getByRole('switch', { name: 'Kitchen', exact: true });
  await card.click();
  await page.waitForFunction(() => !window.madori.lights.find((l) => l.id === 'kitchen_spot').on);
  await card.click();
  await page.waitForFunction(() => window.madori.lights.find((l) => l.id === 'kitchen_spot').on);
  assert.equal(await page.getByRole('dialog').count(), 0, 'a card switch opens no sheet');

  // the fan: speed and oscillation from its sheet
  await page.getByRole('button', { name: /Fan, Bedroom fan/ }).click();
  const fan = page.getByRole('dialog', { name: 'Bedroom fan' });
  await fan.getByRole('slider').fill('70');
  await fan.getByText('70 %').first().waitFor();
  await fan.getByRole('button', { name: 'Oscillation' }).click();
  await fan.getByRole('button', { name: 'Oscillation', pressed: true }).waitFor();
  await fan.getByRole('button', { name: 'Night mode' }).click();
  await fan.getByRole('button', { name: 'Night mode', pressed: true }).waitFor();
  await fan.getByRole('button', { name: 'Auto' }).click();
  await fan.getByRole('button', { name: 'Auto', pressed: true }).waitFor();
  await fan.getByText('4 µg/m³').waitFor();
  await fan.getByRole('switch').click();
  await fan.getByRole('switch', { checked: false }).waitFor();
  await page.keyboard.press('Escape');

  // a drag leaves the camera alone (ADR 8); the wheel and a two-finger pinch only come closer, looking at the same point
  // (a fixed time: the demo's motion sensor stays on, so the frame can only change by the camera)
  await page.goto(`${url}?demo&noext&time=2026-12-01T15:55Z`);
  await page.waitForFunction(() => window.madoriReady, null, { timeout: 90000 });
  await page.waitForTimeout(500);
  const cam = () => engine(() => { const { position: p, target: t } = window.madori.camera; return { p, t, far: Math.hypot(...p.map((v, i) => v - t[i])) }; });
  const before = await cam(), frame = (await page.screenshot()).toString('base64');
  await page.mouse.move(200, 120); await page.mouse.down(); await page.mouse.move(330, 260, { steps: 8 }); await page.mouse.up();
  await page.waitForTimeout(300);
  assert.deepEqual(await cam(), before, 'a drag moved the camera');
  assert.ok((await page.screenshot()).toString('base64') === frame, 'a drag changed the frame');
  await page.mouse.wheel(0, -60);
  await page.waitForTimeout(300);
  const wheeled = await cam();
  const cdp = await page.context().newCDPSession(page), touch = (type, d) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 195 - d, y: 200, id: 1 }, { x: 195 + d, y: 200, id: 2 }] });
  await touch('touchStart', 40); for (const d of [44, 48, 52]) await touch('touchMove', d); await touch('touchEnd');
  await page.waitForTimeout(300);
  const pinched = await cam();
  assert.ok(wheeled.far < before.far && pinched.far < wheeled.far, `the wheel and the pinch come closer: ${before.far}, ${wheeled.far}, ${pinched.far}`);
  assert.deepEqual([wheeled.t, pinched.t], [before.t, before.t], 'zooming looked elsewhere');

  // laid out by its own size: across the bottom on a phone, beside the home on a wide screen or a phone on its side; the keyboard works at once
  for (const [width, height, side] of [[844, 390, true], [1180, 820, true], [820, 1180, false], [390, 844, false]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    const box = await page.getByRole('toolbar', { name: 'Home' }).boundingBox();
    assert.equal(box.x > width * 0.4, side, `the dock at ${width}x${height}`);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `the dock is whole at ${width}x${height}`);
  }
  const near = await cam();
  await page.keyboard.press('-');
  await page.waitForTimeout(300);
  assert.ok((await cam()).far > near.far, 'the - key steps back');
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

  // the least policy that works (F1, fixed): no 'unsafe-eval' and no workers; 'wasm-unsafe-eval' is the Meshopt decoder. The lab page is one file,
  // hence the inline allowances.
  const csp = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; connect-src 'self' data: blob:; img-src 'self' data: blob:; style-src 'unsafe-inline'";
  const strict = await browser.newPage({ viewport: { width: 800, height: 500 } });
  const violations = [];
  strict.on('console', (m) => /Content Security Policy|EvalError|unsafe-eval|Refused/.test(m.text()) && violations.push(m.text()));
  strict.on('pageerror', (e) => violations.push(e.message));
  await strict.route((u) => u.pathname === '/', async (route) => {
    const body = (await (await route.fetch()).text()).replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`);
    await route.fulfill({ status: 200, contentType: 'text/html', body });
  });
  await strict.goto(`${url}?demo&noext`);
  await strict.waitForFunction(() => window.madoriReady, null, { timeout: 90000 });
  assert.deepEqual(violations, [], 'the viewer broke under the strict CSP');
  // selecting a room marks its edge only: the floor keeps the light it has (a veil would read as a lamp coming on)
  const [plain, picked] = await strict.evaluate(() => {
    const v = window.madori, c = document.querySelector('madori-view').shadowRoot.querySelector('canvas');
    const [x, y, w, d] = v.rooms.find((r) => r.name === 'Living room').rect;
    const points = [0.2, 0.35, 0.5, 0.65, 0.8].flatMap((i) => [0.2, 0.35, 0.5, 0.65, 0.8].map((j) => v.project([x + w * i, y + d * j, 1])));
    return [null, 'Living room'].map((room) => {
      v.highlight(room);
      const g = Object.assign(document.createElement('canvas'), { width: c.width, height: c.height }).getContext('2d'); g.drawImage(c, 0, 0); // readable in the task that drew it
      return points.map((p) => [...g.getImageData(Math.round(p.x * c.width / c.clientWidth), Math.round(p.y * c.height / c.clientHeight), 1, 1).data].join());
    });
  });
  assert.ok(plain.some((px) => px !== '0,0,0,0'), 'the floor was read');
  assert.deepEqual(picked, plain);
  console.log('e2e ok');

  // a phone draws at its own pixel ratio and keeps it through slow redraws (the fan animation, a dragged slider)
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await phone.goto(`${url}?demo&noext`);
  await phone.waitForFunction(() => window.madoriReady, null, { timeout: 90000 });
  const sharp = await phone.evaluate(async () => {
    const v = window.madori;
    for (let i = 0; i < 40; i++) { v.setLight(v.lamps[0].id, {}); await new Promise((r) => setTimeout(r, 80)); }
    return { dpr: v.quality.dpr, width: document.querySelector('madori-view').shadowRoot.querySelector('canvas').width };
  });
  assert.deepEqual(sharp, { dpr: 3, width: 1170 });
  await phone.close();

  // a connected home keeps its last picture: shown at once on the next opening, then replaced by the 3D
  const home = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const origin = new URL(url).origin;
  await home.route('**/madori.json', (r) => r.fulfill({ json: { hass: origin, glb: './sample-flat.glb', bindings: {} } }));
  await home.route('**/token.json', (r) => r.fulfill({ json: { token: 'test' } }));
  await home.routeWebSocket(/api\/websocket/, (ws) => { // a Home Assistant that accepts anything and has nothing
    ws.onMessage((m) => { const msg = JSON.parse(m); ws.send(JSON.stringify(msg.type === 'auth' ? { type: 'auth_ok', ha_version: '2026.1.0' } : { id: msg.id, type: 'result', success: true, result: null })); });
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.1.0' }));
  });
  await home.goto(url);
  await home.waitForFunction(() => window.madoriReady, null, { timeout: 90000 });
  await home.evaluate(() => { Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' }); dispatchEvent(new Event('visibilitychange')); });
  assert.match(await home.evaluate(() => localStorage.getItem('madori.last') ?? ''), /^data:image\/jpeg;base64,.{2000}/);
  await home.route('**/sample-flat.glb', async (r) => { await new Promise((ok) => setTimeout(ok, 3000)); await r.continue(); });
  await home.reload();
  await home.locator('#poster.last').waitFor({ timeout: 2000 });
  await home.locator('#poster').waitFor({ state: 'detached', timeout: 90000 });
  // variants of the same home: a list, its choice in the address, its glb loaded; a path of another site is never offered
  await home.unroute('**/sample-flat.glb');
  await home.route('**/other.glb', async (r) => r.fulfill({ contentType: 'model/gltf-binary', body: await readFile(new URL('../../examples/sample-flat.glb', import.meta.url)) }));
  await home.route('**/madori.json', (r) => r.fulfill({ json: { hass: origin, glb: './sample-flat.glb', bindings: {}, variants: { Today: './sample-flat.glb', 'Open island': './other.glb', Elsewhere: 'https://example.com/x.glb' } } }));
  await home.reload();
  const versions = home.getByRole('combobox', { name: 'Version of the home' });
  await versions.waitFor({ timeout: 90000 });
  assert.deepEqual(await versions.locator('option').allTextContents(), ['Today', 'Open island']);
  assert.equal(await versions.inputValue(), 'Today');
  const other = home.waitForRequest('**/other.glb', { timeout: 90000 });
  await versions.selectOption('Open island');
  await other;
  await home.waitForFunction(() => window.madoriReady, null, { timeout: 90000 });
  assert.equal(new URL(home.url()).searchParams.get('variant'), 'Open island');
  assert.equal(await versions.inputValue(), 'Open island');
  await home.close();

  // a piece of furniture to try (?piece=): its volume stands in the flat under its name, and goes away
  const trying = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await trying.goto(`${url}?demo&noext&low=1&piece=250,200,70,80,75&name=Armchair`);
  const tag = trying.locator('.piece');
  await tag.getByText('Armchair · 80 × 70 × 75 cm').waitFor({ timeout: 90000 });
  const where = await tag.boundingBox();
  assert.ok(where.x >= 0 && where.x + where.width <= 390 && where.y >= 0, `its name is on the screen (${JSON.stringify(where)})`);
  await tag.getByRole('button').click();
  assert.equal(await tag.count(), 0);
  // with a model (?model=, a self-made Draco + WebP glb): the piece itself replaces the volume, and turns a quarter at a time
  await trying.goto(`${url}?demo&noext&low=1&piece=250,200,70,80,75&name=Armchair&model=./test-piece.glb`);
  await tag.getByRole('button', { name: 'Turn' }).click({ timeout: 90000 });
  if (process.env.SHOT) await trying.screenshot({ path: process.env.SHOT });
  await tag.getByRole('button', { name: 'Remove' }).click();
  assert.equal(await tag.count(), 0);
  await trying.close();
} catch (e) { failed = e; } finally { await close(); }
if (failed) { console.error(failed); process.exit(1); }
