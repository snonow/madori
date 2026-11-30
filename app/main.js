// Standalone page, the lab. With no address it shows the sample flat on the in-memory source (./sample-flat.glb, or ?glb=; ?demo forces it);
// ?hass=<url> (remembered) connects to Home Assistant with OAuth, ?connect asks for the address.
// Real setups put their config in ./madori.json next to this page: {glb, bindings, scenes, views}.
import '../card/src/madori-view.js';
import { createRegistry } from '../sources/core.js';
import { createMock } from '../sources/mock.js';
import { haSource } from '../sources/ha.js';
import { debugPanel } from './debug.js';
import { normalizeBindings } from '../card/src/logic.js';

const q = new URLSearchParams(location.search);
const view = document.createElement('madori-view');
// ?view=Name or ?cam=x,y,z,tx,ty,tz (cm): a fixed camera, for links and the visual test. window.madori is the engine, for tests.
view.addEventListener('madori-ready', (e) => {
  const c = q.get('cam')?.split(',').map(Number);
  if (c) e.detail.flyTo({ position: c.slice(0, 3), target: c.slice(3) }, 0);
  else view.go(q.get('view'));
  if (q.has('debug')) debugPanel(e.detail);
  window.madori = e.detail;
  window.madoriReady = true;
});

function mount(config, source) {
  config.bindings = normalizeBindings(config.bindings);
  view.config = config;
  view.registry = createRegistry([source], config.bindings);
  document.body.append(view);
}

const hassUrl = q.get('hass') ?? localStorage.getItem('madori.hass');
if (q.has('demo') || !(hassUrl || q.has('connect'))) { // the public lab: no Home Assistant address given, so the sample flat
  // the sample flat (examples/sample-flat.yaml): four lamps, and scenes that set them
  const on = (kelvin, pct) => ({ state: 'on', attributes: { brightness: Math.round(pct * 2.55), color_mode: 'color_temp', color_temp_kelvin: kelvin } });
  const evening = { 'light.example_living_ceiling': on(2700, 85), 'light.example_living_floor': on(2400, 100), 'light.example_kitchen_spot': on(4000, 55), 'light.example_bedside': on(2400, 90) };
  const bright = Object.fromEntries(Object.keys(evening).map((id) => [id, on(4000, 100)]));
  const scenes = { 'scene.example_evening': evening, 'scene.example_bright': bright };
  const mock = createMock({ ...evening, ...Object.fromEntries(Object.keys(scenes).map((id) => [id, { state: 'off', attributes: {} }])) });
  const source = { ...mock, act: (id, action, params) => scenes[id]
    ? Promise.all(Object.entries(scenes[id]).map(([l, t]) => mock.set(l, t.state, t.attributes))) : mock.act(id, action, params) };
  mount({
    glb: q.get('glb') ?? './sample-flat.glb',
    quality: { low: q.has('low') ? q.get('low') === '1' : undefined, post: q.has('post') ? q.get('post') === '1' : undefined, pixelRatio: +q.get('dpr') || undefined },
    bindings: Object.fromEntries(Object.keys(evening).map((id) => [id, { effect: 'light', params: { name: id.replace('light.example_', '').replace('_', ' ').replace(/^./, (c) => c.toUpperCase()) } }])),
    scenes: [{ name: 'Evening', entity: 'scene.example_evening' }, { name: 'Bright', entity: 'scene.example_bright' }],
  }, source);
} else {
  if (!hassUrl) {
    document.body.innerHTML = `<form><label for=u>Home Assistant address</label><input id=u name=hass type=url required placeholder="http://homeassistant.local:8123"><button>Connect</button></form>`;
  } else {
    localStorage.setItem('madori.hass', hassUrl);
    fetch('./madori.json').then((r) => { if (!r.ok) throw new Error('madori.json not found next to this page'); return r.json(); })
      .then((config) => mount(config, haSource({ hassUrl })))
      .catch((e) => { document.body.textContent = e.message; });
  }
}
