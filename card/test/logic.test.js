import test from 'node:test';
import assert from 'node:assert/strict';
import { actionFor, boundLamps, viewStatus, sheetModel, hotspotStyle, mergeEffects, flightMs } from '../src/logic.js';

test('actionFor maps gestures to service calls and clamps', () => {
  assert.deepEqual(actionFor('off'), ['turn_off', {}]);
  assert.deepEqual(actionFor('brightness', 0), ['turn_on', { brightness_pct: 1 }]);
  assert.deepEqual(actionFor('brightness', 250), ['turn_on', { brightness_pct: 100 }]);
  assert.deepEqual(actionFor('kelvin', 100), ['turn_on', { color_temp_kelvin: 2000 }]);
  assert.deepEqual(actionFor('hue', -10), ['turn_on', { hs_color: [350, 100] }]);
  assert.throws(() => actionFor('nope'));
});

test('boundLamps keeps only bound entities', () => {
  const lamps = [{ id: 'a', entity: 'light.example_a' }, { id: 'b', entity: 'light.example_b' }];
  assert.deepEqual(boundLamps(lamps, { 'light.example_b': {} }).map((l) => l.id), ['b']);
});

test('viewStatus is one exclusive state', () => {
  assert.equal(viewStatus({ lamps: [] }).status, 'loading');
  assert.equal(viewStatus({ error: new Error('x'), lamps: [] }).message, 'x');
  assert.equal(viewStatus({ viewer: {}, lamps: [] }).status, 'empty');
  assert.equal(viewStatus({ viewer: {}, lamps: [1] }).status, 'ready');
});

test('sheetModel, hotspotStyle, mergeEffects, flightMs', () => {
  assert.deepEqual(sheetModel({ on: true, intensity: 0.5 }), { on: true, brightness: 50 });
  assert.deepEqual(sheetModel(undefined), { on: false, brightness: 0 });
  assert.equal(hotspotStyle({ visible: false, x: 1, y: 1 }).visible, false);
  assert.deepEqual(hotspotStyle({ visible: true, x: 10.4, y: 20.6 }, 5), { visible: true, x: 5, y: 16 });
  assert.deepEqual(mergeEffects({ a: 1 }, { b: 2 }), { a: 1, b: 2 });
  assert.equal(flightMs(true), 0);
  assert.equal(flightMs(false), 900);
});

import { normalizeBindings, samePath, hassOrigin } from '../src/logic.js';
test('normalizeBindings accepts shorthand', () => {
  assert.deepEqual(normalizeBindings({ 'light.example_a': 'light', 'light.example_b': { effect: 'glow' } }),
    { 'light.example_a': { effect: 'light' }, 'light.example_b': { effect: 'glow' } });
});

test('samePath keeps same-origin relative paths only', () => {
  for (const ok of ['./a.glb', 'a.glb', '/lab/a.glb', 'dir/a.glb?x=1']) assert.equal(samePath(ok, 'F'), ok);
  for (const bad of ['https://evil.example/a.glb', 'http://x/a.glb', '//evil.example/a.glb', '\\\\evil\\a.glb', 'data:text/plain,x', 'blob:abc', 'javascript:alert(1)', ' https://x', '']) assert.equal(samePath(bad, 'F'), 'F', bad);
  assert.equal(samePath(null, 'F'), 'F');
});

test('hassOrigin accepts http(s) addresses only and drops path and credentials', () => {
  assert.equal(hassOrigin('http://homeassistant.local:8123/lovelace/0'), 'http://homeassistant.local:8123');
  assert.equal(hassOrigin('https://u:p@ha.example/'), 'https://ha.example');
  for (const bad of ['javascript:alert(1)', 'ftp://x', 'nonsense', '']) assert.equal(hassOrigin(bad), null, bad);
});

import { dollhouse, isCut, cutHeight, mood, governor, stepDown, smoothstep } from '../../engine/src/util.js';
test('dollhouse: above the centre at 50 degrees, the whole rectangle in frame', () => {
  const v = dollhouse([0, 0, 600, 400], [0, 1], { fov: 45, aspect: 2 });
  assert.deepEqual(v.target, [300, 200, 0]);
  const d = Math.hypot(...v.position.map((p, i) => p - v.target[i])), r = Math.hypot(600, 400) / 2;
  assert.ok(Math.abs(Math.asin(v.position[2] / d) * 180 / Math.PI - 50) < 1e-6, 'elevation');
  assert.ok(v.position[1] < 200 && v.position[0] === 300, 'behind the centre along dir');
  assert.ok(r / d <= Math.sin(22.5 * Math.PI / 180) + 1e-9, 'fits');
  assert.equal(Math.round(dollhouse([0, 0, 100, 100], [1, 0]).position[2]), Math.round(450 * Math.sin(50 * Math.PI / 180)), 'never closer than min');
});

test('isCut: the near walls go down to the cut height, the far wall stays', () => {
  const s = { dir: [0, -1], box: [0.15, -5.35, 6.35, -0.15], y: 1 }; // flat 0..6.5 x 0..-5.5 (three z), camera at +z looking -z
  assert.ok(isCut([3, 2, -0.05], s), 'near wall above the cut');
  assert.ok(!isCut([3, 0.5, -0.05], s), 'near wall below the cut');
  assert.ok(!isCut([3, 2, -5.45], s), 'far wall');
  assert.ok(!isCut([3, 2, 3], s), 'outside the flat');
  assert.ok(Math.abs(cutHeight(10, 0, 2.5) - 1) < 1e-9 && Math.abs(cutHeight(1.6, 0, 2.5) - 2.6) < 1e-9, 'cut only from above');
  assert.deepEqual(mood(-20), { day: 0, night: 1 }); assert.deepEqual(mood(0), { day: 0, night: 0 }); assert.deepEqual(mood(40), { day: 1, night: 0 });
});

test('governor steps down after 2 s below 30 fps, not on a pause', () => {
  let n = 0;
  const g = governor(() => n++);
  for (let t = 0, i = 0; i < 70; i++) g.tick((t += 50)); // 20 fps for 3.5 s
  assert.equal(n, 1);
  n = 0; const h = governor(() => n++);
  for (let t = 0, i = 0; i < 200; i++) h.tick((t += 16)); // 60 fps
  h.tick(10000 + 5000); h.tick(10000 + 5050); // a long pause (render on demand), then one slow frame
  assert.equal(n, 0);
  n = 0; const slowDevice = governor(() => n++);
  for (let t = 0, i = 0; i < 9; i++) slowDevice.tick((t += 400)); // 2.5 fps: slow, not idle
  assert.equal(n, 1);
});

test('stepDown: post first, then pixel ratio, then stops', () => {
  assert.deepEqual(stepDown({ post: true, dpr: 2 }), { post: false, dpr: 2 });
  assert.deepEqual(stepDown({ post: false, dpr: 2 }), { post: false, dpr: 1.5 });
  assert.deepEqual(stepDown({ post: false, dpr: 1.2 }), { post: false, dpr: 1 });
  assert.deepEqual(stepDown({ post: false, dpr: 1 }), { post: false, dpr: 0.75 });
  assert.equal(stepDown({ post: false, dpr: 0.75 }), null);
  assert.equal(smoothstep(0, 10, 5), 0.5);
});
