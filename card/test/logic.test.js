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

import { normalizeBindings } from '../src/logic.js';
test('normalizeBindings accepts shorthand', () => {
  assert.deepEqual(normalizeBindings({ 'light.example_a': 'light', 'light.example_b': { effect: 'glow' } }),
    { 'light.example_a': { effect: 'light' }, 'light.example_b': { effect: 'glow' } });
});
