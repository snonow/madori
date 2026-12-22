import test from 'node:test';
import assert from 'node:assert/strict';
import { effectFor, kelvinToRgb, hsToRgb, createRegistry } from '../core.js';
import { createMock } from '../mock.js';

const close = (a, b, eps = 0.02) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${a} vs ${b}`));

test('kelvin: warm is red-heavy, daylight is neutral, cool is blue-heavy', () => {
  const [r, g, b] = kelvinToRgb(2000);
  assert.ok(r === 1 && g < r && b < g);
  close(kelvinToRgb(6500), [1, 1, 1], 0.03);
  const [r2, , b2] = kelvinToRgb(10000);
  assert.ok(b2 === 1 && r2 < b2);
  close(kelvinToRgb(2700), [1, 0.69, 0.35], 0.05);
});

test('hs to rgb', () => {
  close(hsToRgb([0, 100]), [1, 0, 0]);
  close(hsToRgb([120, 100]), [0, 1, 0]);
  close(hsToRgb([240, 0]), [1, 1, 1]);
});

test('light effect', () => {
  const L = { effect: 'light' };
  assert.deepEqual(effectFor({ id: 'light.example_a', state: 'off', attributes: {} }, L), { on: false, intensity: 0, rgb: [1, 1, 1], available: true });
  assert.equal(effectFor({ id: 'x', state: 'on', attributes: {} }, L).intensity, 1);
  assert.equal(effectFor({ id: 'x', state: 'on', attributes: { brightness: 51 } }, L).intensity, 0.2);
  close(effectFor({ id: 'x', state: 'on', attributes: { rgb_color: [255, 0, 51] } }, L).rgb, [1, 0, 0.2]);
  close(effectFor({ id: 'x', state: 'on', attributes: { hs_color: [0, 100] } }, L).rgb, [1, 0, 0]);
  const warm = effectFor({ id: 'x', state: 'on', attributes: { color_mode: 'color_temp', color_temp_kelvin: 2200 } }, L);
  assert.ok(warm.rgb[0] > warm.rgb[2]);
});

test('sensor effects', () => {
  const motion = { id: 'binary_sensor.example_motion', state: 'on', attributes: {} };
  assert.deepEqual(effectFor(motion, { effect: 'presence' }), { present: true, available: true });
  assert.deepEqual(effectFor(motion, { effect: 'glow', params: { rgb: [0, 1, 0] } }), { on: true, intensity: 1, rgb: [0, 1, 0], available: true });
  assert.deepEqual(effectFor({ id: 's', state: '21.5', attributes: { unit_of_measurement: '°C' } }, { effect: 'label' }), { text: '21.5 °C', available: true });
  assert.equal(effectFor({ id: 'l', state: 'unavailable', attributes: {} }, { effect: 'light' }).available, false);
  assert.deepEqual(effectFor({ id: 'camera.example', state: 'idle', attributes: { entity_picture: '/api/camera_proxy/camera.example?token=t' } }, { effect: 'camera' }),
    { picture: '/api/camera_proxy/camera.example?token=t', available: true });
  assert.throws(() => effectFor(motion, { effect: 'nope' }));
});

test('mock source: subscribe, act, unsubscribe', async () => {
  const m = createMock();
  const seen = [];
  const off = m.subscribe((ts) => seen.push(...ts));
  assert.equal(seen.length, 4);
  await m.act('light.example_lamp', 'turn_on', { brightness_pct: 50, hs_color: [0, 100] });
  const lamp = seen.at(-1);
  assert.equal(lamp.state, 'on');
  assert.equal(lamp.attributes.brightness, 128);
  await m.act('light.example_lamp', 'toggle');
  assert.equal(seen.at(-1).state, 'off');
  off();
  await m.act('light.example_lamp', 'toggle');
  assert.equal(seen.at(-1).state, 'off');
  await assert.rejects(m.act('light.example_nope', 'toggle'));
});

test('registry: bound things only, act routes to owner', async () => {
  const m = createMock();
  const reg = createRegistry([m], { 'light.example_lamp': { effect: 'light' }, 'sensor.example_temperature': { effect: 'label' } });
  const out = [];
  reg.subscribe((e) => out.push(e));
  assert.deepEqual(Object.keys(out[0]).sort(), ['light.example_lamp', 'sensor.example_temperature']);
  await reg.act('light.example_lamp', 'turn_on');
  assert.equal(out.at(-1)['light.example_lamp'].on, true);
});

test("fan: speed, off reads 0, and oscillation is left out when the fan cannot", () => {
  const binding = { effect: "fan" };
  assert.deepEqual(effectFor({ state: "on", attributes: { percentage: 40, oscillating: false } }, binding), { on: true, speed: 40, oscillating: false, available: true });
  assert.deepEqual(effectFor({ state: "off", attributes: { percentage: 40 } }, binding), { on: false, speed: 0, oscillating: undefined, available: true });
});

test("mock fan: a speed turns it on, oscillation keeps the state", async () => {
  const m = createMock({ "fan.a": { state: "off", attributes: {} } });
  let t;
  m.subscribe((things) => (t = things[0]));
  await m.act("fan.a", "set_percentage", { percentage: 70 });
  await m.act("fan.a", "oscillate", { oscillating: true });
  assert.equal(t.state, "on");
  assert.deepEqual(t.attributes, { percentage: 70, oscillating: true });
});

test("a fan with modes says which, and a choice gives its value and options", () => {
  assert.deepEqual(effectFor({ state: "on", attributes: { percentage: 30, preset_mode: "auto", preset_modes: ["auto", "manual"] } }, { effect: "fan" }),
    { on: true, speed: 30, oscillating: undefined, preset: "auto", presets: ["auto", "manual"], available: true });
  assert.deepEqual(effectFor({ state: "0", attributes: {} }, { effect: "choice", params: { options: [0, 30] } }), { value: "0", options: ["0", "30"], available: true });
});
