import test from 'node:test';
import assert from 'node:assert/strict';
import { actionFor, boundLamps, viewStatus, sheetModel, hotspotStyle, mergeEffects, flightMs, rgbToHs, wheelHs, wheelXY, climate, pieceOf } from '../src/logic.js';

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
  // the browser drops tabs and newlines anywhere, and control characters at the start, before it reads an address
  for (const bad of ['/\t/evil.example/a.glb', '/\n/evil.example/a.glb', '\r//evil.example/a.glb', 'java\tscript:alert(1)', '\u0001//evil.example/a.glb', 7, {}]) assert.equal(samePath(bad, 'F'), 'F');
  assert.equal(samePath(null, 'F'), 'F');
});

test('hassOrigin accepts http(s) addresses only and drops path and credentials', () => {
  assert.equal(hassOrigin('http://homeassistant.local:8123/lovelace/0'), 'http://homeassistant.local:8123');
  assert.equal(hassOrigin('https://u:p@ha.example/'), 'https://ha.example');
  for (const bad of ['javascript:alert(1)', 'ftp://x', 'nonsense', '']) assert.equal(hassOrigin(bad), null, bad);
});

import { isCut, cutHeight, mood, governor, stepDown, smoothstep } from '../../engine/src/util.js';
test('isCut: the near walls go down to the cut height, the far wall stays', () => {
  const s = { dir: [0, -1], box: [0.15, -5.35, 6.35, -0.15], y: 1 }; // flat 0..6.5 x 0..-5.5 (three z), camera at +z looking -z
  assert.ok(isCut([3, 2, -0.05], s), 'near wall above the cut');
  assert.ok(!isCut([3, 0.5, -0.05], s), 'near wall below the cut');
  assert.ok(!isCut([3, 2, -5.45], s), 'far wall');
  assert.ok(!isCut([3, 2, 3], s), 'outside the flat');
  assert.ok(Math.abs(cutHeight(10, 0, 2.5) - 1) < 1e-9 && Math.abs(cutHeight(1.6, 0, 2.5) - 2.6) < 1e-9, 'cut only from above');
  assert.ok(Math.abs(cutHeight(2.3, 0, 2.5) - 1) < 1e-9, 'a close framing just under the ceiling still sees over the walls');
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

import { frame } from '../../engine/src/util.js';
test('frame: the points fill the region, portrait and landscape, a sheet leaves the bottom out', () => {
  const pts = [];
  for (const x of [0, 650]) for (const y of [0, 550]) for (const z of [0, 100]) pts.push([x, y, z]);
  for (const [aspect, region] of [[390 / 844, [-0.92, -0.5, 0.92, 0.85]], [844 / 390, [-0.92, -0.85, 0.92, 0.85]]]) {
    const { position: C, target: T } = frame(pts, [1, 1], { aspect, region });
    // project with a plain look-at camera
    const f = T.map((v, i) => v - C[i]), lf = Math.hypot(...f), F = f.map((v) => v / lf);
    const R = [F[1], -F[0], 0].map((v) => v / Math.hypot(F[0], F[1])), U = [R[1] * F[2] - R[2] * F[1], R[2] * F[0] - R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
    const ty = Math.tan(22.5 * Math.PI / 180), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const ndc = pts.map((p) => { const d = p.map((v, i) => v - C[i]), z = dot(d, F); return [dot(d, R) / (z * ty * aspect), dot(d, U) / (z * ty)]; });
    const xs = ndc.map((p) => p[0]), ys = ndc.map((p) => p[1]), eps = 0.02;
    assert.ok(Math.min(...xs) >= region[0] - eps && Math.max(...xs) <= region[2] + eps && Math.min(...ys) >= region[1] - eps && Math.max(...ys) <= region[3] + eps, 'inside the region');
    const fill = Math.max((Math.max(...xs) - Math.min(...xs)) / (region[2] - region[0]), (Math.max(...ys) - Math.min(...ys)) / (region[3] - region[1]));
    assert.ok(fill > 0.97, `fills the region (${fill})`);
    assert.ok(C[2] > 100, 'above the flat');
  }
});

import { zoomed, ZOOM } from '../../engine/src/util.js';
test('zoomed: closer or farther along the same line to the same target, a little only', () => {
  const v = { position: [0, -400, 600], target: [0, 0, 0] };
  assert.deepEqual(zoomed(v, 2), { position: [0, -200, 300], target: [0, 0, 0] });
  assert.deepEqual(zoomed(v, 1), v);
  assert.deepEqual(zoomed(v, 100).position, zoomed(v, ZOOM[1]).position, 'never closer than ZOOM allows');
  assert.deepEqual(zoomed(v, 0.01).position, zoomed(v, ZOOM[0]).position, 'never farther');
});

import { roomOf, groupModel, sceneCalls, strings } from '../src/logic.js';
test('roomOf: inside a room, else the nearest', () => {
  const rooms = [{ name: 'A', rect: [0, 0, 100, 100] }, { name: 'B', rect: [100, 0, 100, 100] }];
  assert.equal(roomOf([50, 50], rooms), 'A');
  assert.equal(roomOf([150, 50], rooms), 'B');
  assert.equal(roomOf([230, 50], rooms), 'B');
  assert.equal(roomOf([0, 0], []), null);
});
test('groupModel: any on, mean of the lit, unavailable left out', () => {
  assert.deepEqual(groupModel([{ on: true, intensity: 0.2 }, { on: true, intensity: 0.6 }, { on: false }, { on: false, available: false }, undefined]),
    { on: true, brightness: 40, count: 5, lit: 2, available: 3 });
  assert.equal(groupModel([{ on: false }]).on, false);
});
test('sceneCalls: HA scene, lights map, all off', () => {
  assert.deepEqual(sceneCalls({ entity: 'scene.example' }, []), [['scene.example', 'turn_on', {}]]);
  assert.deepEqual(sceneCalls({ lights: { 'light.a': { brightness_pct: 40 }, 'light.b': false } }, []), [['light.a', 'turn_on', { brightness_pct: 40 }], ['light.b', 'turn_off', {}]]);
  assert.deepEqual(sceneCalls({ off: true }, ['light.a']), [['light.a', 'turn_off', {}]]);
});
test('strings: yaml language, else English', () => {
  assert.equal(strings('fr-FR').allOff, 'Tout éteindre');
  assert.equal(strings('xx').allOff, 'All off');
  assert.equal(strings('fr').lights(3, 1), '3 lumières · 1 allumée');
});

import { wheelPins, spread, snapTo, initials } from '../src/wheel.js';
import { topRoom, within, crumbs, zonesOf, tapRoom } from '../src/logic.js';
test('the hierarchy: zones belong to a room, a tap picks the room first, then its zones', () => {
  const rooms = [{ name: 'Hall' }, { name: 'Closet', parent: 'Hall' }, { name: 'Living' }, { name: 'Bed', parent: 'Living' }];
  assert.equal(topRoom('Closet', rooms), 'Hall');
  assert.equal(topRoom('Living', rooms), 'Living');
  assert.ok(within('Closet', 'Hall', rooms) && within('Hall', 'Hall', rooms) && !within('Bed', 'Hall', rooms));
  assert.deepEqual(crumbs('Bed', rooms), ['Living', 'Bed']);
  assert.deepEqual(crumbs('Hall', rooms), ['Hall']);
  assert.deepEqual(zonesOf('Hall', rooms), ['Closet']);
  assert.equal(tapRoom('Closet', null, rooms), 'Hall', 'from the overview a zone selects its room');
  assert.equal(tapRoom('Closet', 'Hall', rooms), 'Closet', 'inside the room, the zone');
  assert.equal(tapRoom('Bed', 'Closet', rooms), 'Living', 'another room: the whole room');
  assert.equal(tapRoom('Hall', 'Closet', rooms), 'Hall', 'back to the room from its zone');
});

test('the wheel and a lamp colour agree', () => {
  assert.deepEqual(rgbToHs([1, 0, 0]), [0, 100]);
  assert.deepEqual(wheelHs(1, 0), [90, 100]);
  const [x, y] = wheelXY([200, 60]);
  assert.deepEqual(wheelHs(x, y), [200, 60]);
});

test('the wheel: one pin per colour, lamps joined by hand stay together, a lamp taken out keeps its own pin', () => {
  const red = { id: 'a', rgb: [1, 0, 0] }, red2 = { id: 'b', rgb: [1, 0.02, 0.02] }, blue = { id: 'c', rgb: [0, 0, 1] };
  const ids = (...a) => wheelPins(...a).map((p) => p.ids.join(''));
  assert.deepEqual(ids([red, red2, blue]), ['ab', 'c'], 'the same colour is one pin');
  assert.deepEqual(ids([red, red2, blue], [['a', 'c']]), ['abc'], 'joined by hand, whatever Home Assistant still says');
  assert.deepEqual(ids([red, red2, blue], [], new Set(['b'])), ['a', 'b', 'c'], 'taken out');
  assert.deepEqual(ids([red2, red, blue], [], new Set(['b'])), ['b', 'a', 'c'], 'in any order');
  const at = spread(wheelPins([red, red2], [], new Set(['b'])));
  assert.ok(Math.hypot(at[0][0] - at[1][0], at[0][1] - at[1][1]) > 0.25 && at.every(([x, y]) => Math.hypot(x, y) <= 1.001), 'both can be picked, on the disc');
  assert.equal(snapTo([0, 0], [null, [0.5, 0], [0.1, 0.1]]), 2);
  assert.equal(snapTo([0, 0], [[0.5, 0]]), -1);
  assert.deepEqual(['Living floor', 'Spot', 'Bedside'].map(initials), ['LF', 'SP', 'BE']);
});

test('climate averages what a room measures', () => {
  const b = { a: { params: { measure: 'temperature', at: [0, 0] } }, fan: { params: { at: [9, 9] } }, c: { params: { measure: 'temperature', of: 'fan' } } };
  const fx = { a: { text: '20 °C' }, c: { text: '23 °C' } };
  assert.deepEqual(climate(b, fx).temperature, { value: '21.5', unit: '°C' });
  assert.equal(climate(b, fx, (at) => at?.[0] === 9).temperature.value, '23.0');
  assert.equal(climate(b, fx).humidity, null);
});

test('pieceOf reads a piece of furniture from the address, and refuses anything else', () => {
  assert.deepEqual(pieceOf('236,555,65,74,75'), { at: [236, 555, 0], size: [65, 74, 75] });
  assert.deepEqual(pieceOf('93.7,183,60,1.8,1.8,147').at, [93.7, 183, 147]);
  for (const bad of [null, '', '1,2,3', 'a,2,3,4,5', '1,2,0,4,5', '1,2,3,4,99999', '1,2,3,4,5,-1', '1,2,3,4,5,6,7']) assert.equal(pieceOf(bad), null, String(bad));
});

import { readFileSync } from 'node:fs';
test('every field the view shows or hides on is reactive (the ask bubble stayed blank until something else redrew)', () => {
  const src = readFileSync(new URL('../src/madori-view.js', import.meta.url), 'utf8');
  const props = src.match(/static properties = \{([\s\S]*?)\n  \};/)[1];
  const shown = [...new Set([...src.matchAll(/\$\{this\.(_\w+) \?/g)].map((m) => m[1]))];
  assert.ok(shown.includes('_chat'));
  for (const f of shown) assert.match(props, new RegExp(`\\b${f}: \\{ state: true \\}`), f);
});


import { fitPiece } from '../../engine/src/util.js';
test('fitPiece lays a model along its place, turns it on request, fits units', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  let f = fitPiece([0.8, 0.6], [80, 60]); // already along: as it is
  near(f.angle, 0); near(f.scale, 1);
  f = fitPiece([0.6, 0.8], [80, 60]); // long side across: a quarter turn
  near(f.angle, Math.PI / 2); near(f.scale, 1);
  f = fitPiece([0.8, 0.6], [80, 60], 2); // the owner turns it to face the room
  near(f.angle, Math.PI); near(f.scale, 1);
  near(fitPiece([80, 60], [80, 60]).scale, 0.01); // a model in centimetres
  near(fitPiece([1, 0.5], [80, 60]).scale, 0.8); // too long: shrinks whole, never stretched
});
