// Light and framing checks of the sample flat at phone size (390x844, SwiftShader, post-processing off), as measured numbers:
// - window-only daylight: at noon with every lamp off, the kitchen and the bathroom (no window, a door to a lit room) are much darker than
//   the rooms with a window (measured in the clay view: every surface the same grey, so the pixels are the light);
// - the sun moves: the sunlit spot of the flat is somewhere else at 09:30 and at 13:30 (the sun patch follows the sun);
// - viewpoint stops: a horizontal swipe turns the overview to the next stop, the whole flat stays on screen at each of the 4 stops;
// - every room framing keeps its floor on screen, above the sheet.
// Run under: flock /tmp/madori-browser.lock node test/light.mjs (after npm run build:app)
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { start } from './serve.mjs';

const { url, browser, close } = await start();
let failed;
const bad = [], check = (ok, msg) => { if (!ok) { bad.push(msg); console.log('FAIL', msg); } };
const W = 390, H = 844;
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, hasTouch: true, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const open = async (q) => {
    await page.goto(`${url}?demo&noext&low=0&post=0&dpr=1&${q}`);
    await page.waitForFunction(() => window.madoriReady, null, { timeout: 120000 });
    await page.waitForTimeout(400);
  };
  // floor points of a room (a grid inside its rect), projected; only the visible ones (not behind furniture or a wall)
  const floor = (name, n = 9) => page.evaluate(([name, n]) => {
    const [x, y, w, d] = window.madori.rooms.find((r) => r.name === name).rect, out = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const p = window.madori.project([x + w * (0.12 + 0.76 * i / (n - 1)), y + d * (0.12 + 0.76 * j / (n - 1)), 1]);
      if (p.visible) out.push([p.x, p.y]);
    }
    return out;
  }, [name, n]);
  const luma = async (pts) => {
    const img = PNG.sync.read(await page.screenshot());
    return pts.map(([x, y]) => { const i = (Math.round(y) * img.width + Math.round(x)) * 4; return 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; });
  };
  const median = (a) => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };
  const allOff = () => page.evaluate(() => window.madori.lights.filter((l) => l.lamp).forEach((l) => window.madori.setLight(l.id, { on: false })));

  // 1. noon, lamps off: the light comes through the windows only
  await open('time=2026-12-01T11:30Z');
  // the floor samples depend on where the walls hide them: measured in the framing without the dock's room cards, not on what the dock holds
  await page.evaluate(() => { const v = document.querySelector('madori-view'); const s = document.createElement('style'); s.textContent = '.cards { display: none !important }'; v.shadowRoot.append(s); v._frame(0); });
  await allOff();
  await page.evaluate(() => { window.madori.clay = true; });
  const lin = (v) => (v / 255) ** 2.2; // ~ the light, before the display curve
  const floorLight = async (name) => lin(median(await luma(await floor(name))));
  const lit = Math.max(await floorLight('Living room'), await floorLight('Bedroom')), kitchen = (await floorLight('Kitchen')) / lit, bath = (await floorLight('Bathroom')) / lit;
  console.log(`noon, lamps off, clay: floor light against the brightest window-lit room: kitchen ${kitchen.toFixed(3)}, bathroom ${bath.toFixed(3)}`);
  check(kitchen < 0.3, `the windowless kitchen is lit like a room with a window at noon (${kitchen.toFixed(3)})`);
  check(bath < 0.2, `the windowless bathroom is lit like a room with a window at noon (${bath.toFixed(3)})`);

  // what got brighter and what got darker from 09:30 to 13:30 (same sun height, from the south-east, then the south-west): with a sun patch
  // that follows the sun both exist, apart; a sun that only changes strength (a baked one) brightens or darkens all together
  const shot = async (time) => {
    await page.evaluate((t) => window.madori.setTime(t), time);
    await page.waitForTimeout(300);
    const img = PNG.sync.read(await page.screenshot());
    return (x, y) => { const i = (y * img.width + x) * 4; return 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; };
  };
  const a = await shot('2026-12-01T09:30Z'), b = await shot('2026-12-01T13:30Z'), up = [], down = [];
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) { const d = b(x, y) - a(x, y); if (d > 25) up.push([x, y]); if (d < -25) down.push([x, y]); }
  const mean = (ps) => [0, 1].map((k) => ps.reduce((s, p) => s + p[k], 0) / Math.max(1, ps.length));
  const [u, v] = [mean(up), mean(down)], moved = Math.hypot(u[0] - v[0], u[1] - v[1]);
  console.log(`09:30 -> 13:30: ${up.length * 4} px brighter around ${u.map(Math.round)}, ${down.length * 4} px darker around ${v.map(Math.round)}: ${moved.toFixed(0)} px apart`);
  check(up.length > 50 && down.length > 50 && moved > 25, `the sun patch did not move between 09:30 and 13:30`);

  // 2. night, lamps off: the fill light follows the baked occlusion, so the foot of a wall is darker than the middle of the room (a flat
  // fill drew both the same, and furniture floated)
  await open('time=2026-12-01T23:00Z');
  await allOff();
  await page.waitForTimeout(300);
  const strip = (off) => page.evaluate((off) => { // floor points `off` cm from the bedroom's walls
    const [x, y, w, d] = window.madori.rooms.find((r) => r.name === 'Bedroom').rect, out = [];
    for (let t = 0.1; t < 0.95; t += 0.02) for (const p of [[x + w * t, y + off, 1], [x + w * t, y + d - off, 1], [x + off, y + d * t, 1], [x + w - off, y + d * t, 1]]) { const q = window.madori.project(p); if (q.visible) out.push([q.x, q.y]); }
    return out;
  }, off);
  const foot = lin(median(await luma(await strip(9)))), open_ = lin(median(await luma(await strip(110)))), contact = foot / open_;
  console.log(`night, lamps off: floor light at the foot of the walls against the open floor ${contact.toFixed(2)}`);
  check(contact < 0.85, `the fill light is flat: no contact shadow at the foot of the walls (${contact.toFixed(2)})`);

  // 3. viewpoint stops: a swipe turns the overview; the flat stays whole on screen at every stop
  await open('time=2026-12-01T15:55Z');
  const box = () => page.evaluate(() => {
    const ps = window.madori.rooms.flatMap(({ rect: [x, y, w, d] }) => [[x, y, 0], [x + w, y, 0], [x, y + d, 0], [x + w, y + d, 0]]).map((p) => window.madori.project(p));
    return { x0: Math.min(...ps.map((p) => p.x)), x1: Math.max(...ps.map((p) => p.x)), y0: Math.min(...ps.map((p) => p.y)), y1: Math.max(...ps.map((p) => p.y)) };
  });
  const cams = new Set();
  for (let stop = 0; stop < 4; stop++) {
    const c = await page.evaluate(() => JSON.stringify(window.madori.camera.position.map(Math.round))), bb = await box();
    console.log(`stop ${stop}: camera ${c}, flat on screen x ${bb.x0.toFixed(0)}..${bb.x1.toFixed(0)}, y ${bb.y0.toFixed(0)}..${bb.y1.toFixed(0)}`);
    check(bb.x0 >= 0 && bb.x1 <= W && bb.y0 >= 0 && bb.y1 <= H && bb.x1 - bb.x0 > W * 0.6, `stop ${stop}: the flat is not whole on screen`);
    cams.add(c);
    const cdp = await page.context().newCDPSession(page), t = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 180, id: 1 }] });
    await t('touchStart', 320); for (const x of [260, 180, 100]) await t('touchMove', x); await t('touchEnd');
    await page.waitForTimeout(400);
  }
  check(cams.size === 4, 'a swipe did not turn the view to 4 different stops');
  check(await page.evaluate(() => JSON.stringify(window.madori.camera.position.map(Math.round))) === [...cams][0], 'four swipes do not come back to the first stop');

  // 4. every room framing: the room's floor is on screen, above the sheet
  for (const name of await page.evaluate(() => window.madori.rooms.map((r) => r.name))) {
    await page.evaluate((n) => document.querySelector('madori-view').go(n), name);
    await page.waitForTimeout(600);
    const top = await page.evaluate(() => document.querySelector('madori-view').shadowRoot.querySelector('.sheet')?.getBoundingClientRect().top ?? 844);
    const r = await page.evaluate((n) => { const [x, y, w, d] = window.madori.rooms.find((q) => q.name === n).rect; return [[x, y], [x + w, y], [x, y + d], [x + w, y + d]].map(([a, b]) => window.madori.project([a, b, 0])); }, name);
    const ok = r.every((p) => p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= top);
    console.log(`room ${name}: floor corners ${r.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}; sheet top ${top.toFixed(0)}`);
    check(ok, `room ${name}: its floor is not whole on screen above the sheet`);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(bad, [], 'light checks failed');
  console.log('light ok');
} catch (e) { failed = e; } finally { await close(); }
if (failed) { console.error(failed); process.exit(1); }
