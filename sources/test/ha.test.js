// Runs against a fake HA websocket server. Set MADORI_HA_URL + MADORI_HA_TOKEN to run the same
// tests against a real Home Assistant with the demo integration (light.bed_light).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createConnection, createLongLivedTokenAuth } from 'home-assistant-js-websocket';
import { haSource } from '../ha.js';
import { startFakeHA, TOKEN } from './fake-ha.js';

const real = process.env.MADORI_HA_URL && process.env.MADORI_HA_TOKEN;
const LIGHT = real ? 'light.bed_light' : 'light.example_lamp';
let url, token, external, closeFake, conn;

before(async () => {
  if (real) {
    url = process.env.MADORI_HA_URL; token = process.env.MADORI_HA_TOKEN;
    external = async (id, state) => fetch(`${url}/api/services/light/turn_${state}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ entity_id: id }),
    });
  } else {
    const fake = await startFakeHA({ [LIGHT]: { s: 'off', a: { friendly_name: 'Example lamp' } } });
    ({ url, close: closeFake, external } = fake); token = TOKEN;
  }
  conn = await createConnection({ auth: createLongLivedTokenAuth(url, token) });
});
after(() => { conn?.close(); closeFake?.(); });

const waitFor = (src, pred) => new Promise((resolve) => {
  let off;
  off = src.subscribe((ts) => { const t = ts.find(pred); if (t) { queueMicrotask(() => off()); resolve(t); } });
});

test('initial state, then external change arrives in under 300 ms', async () => {
  const src = haSource({ connection: conn });
  const cur = await waitFor(src, (t) => t.id === LIGHT);
  const to = cur.state === 'on' ? 'off' : 'on'; // always a real change
  const t0 = performance.now();
  const p = waitFor(src, (t) => t.id === LIGHT && t.state === to);
  await external(LIGHT, to);
  await p;
  const ms = performance.now() - t0;
  console.log(`# latency state change -> callback: ${ms.toFixed(1)} ms (${real ? 'real HA' : 'fake HA'})`);
  assert.ok(ms < 300, `${ms} ms`);
});

test('act: optimistic update first, HA confirms after', async () => {
  const src = haSource({ auth: createLongLivedTokenAuth(url, token) });
  await waitFor(src, (t) => t.id === LIGHT);
  const seen = [];
  const off = src.subscribe((ts) => seen.push(...ts.filter((t) => t.id === LIGHT)));
  seen.length = 0;
  const done = src.act(LIGHT, 'turn_on', { brightness_pct: 40 });
  assert.equal(seen[0].state, 'on'); // optimistic, synchronous with the call
  assert.equal(seen[0].attributes.brightness, 102);
  await done;
  await waitFor(src, (t) => t.id === LIGHT && t.state === 'on' && t.attributes.brightness === 102);
  off();
  await src.close();
});

test('act failure rolls the optimistic state back and rejects', async () => {
  const src = haSource({ connection: conn });
  const keep = src.subscribe(() => {}); // stay subscribed so HA's snapshot cannot interleave
  const first = await waitFor(src, (t) => t.id === LIGHT);
  const seen = [];
  const off = src.subscribe((ts) => seen.push(...ts.filter((t) => t.id === LIGHT)));
  seen.length = 0;
  await assert.rejects(src.act(LIGHT, 'turn_on', { brightness_pct: 500 }));
  off(); keep();
  assert.equal(seen.length, 2); // optimistic, then rollback
  assert.equal(seen[0].attributes.brightness, 255 * 5);
  assert.equal(seen[1].state, first.state);
  assert.equal(seen[1].attributes.brightness, first.attributes.brightness);
});

test('status: online once connected, offline when Home Assistant cannot be reached', async () => {
  const ok = haSource({ connection: conn }), seen = [];
  const off = ok.subscribe(() => {});
  await new Promise((r) => ok.onStatus((s) => { seen.push(s); r(); }));
  assert.deepEqual(seen, ['online']);
  off();
  const bad = haSource({ auth: createLongLivedTokenAuth('http://127.0.0.1:9', token) });
  bad.subscribe(() => {});
  assert.equal(await new Promise((r) => bad.onStatus(r)), 'offline');
});
