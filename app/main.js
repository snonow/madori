// Standalone page, the lab. With no address it shows the sample flat on the in-memory source (./sample-flat.glb, or ?glb=; ?demo forces it);
// ?hass=<url> (remembered) connects to Home Assistant with OAuth, ?connect asks for the address.
// Real setups put their config in ./madori.json next to this page: {glb, bindings, scenes, views}.
import '../card/src/madori-view.js';
import { createRegistry } from '../sources/core.js';
import { createMock } from '../sources/mock.js';
import { haSource } from '../sources/ha.js';
import { debugPanel } from './debug.js';
import { normalizeBindings, samePath, hassOrigin } from '../card/src/logic.js';
import { getAuth } from 'home-assistant-js-websocket';

const q = new URLSearchParams(location.search);
const view = document.createElement('madori-view');
// ?view=Name or ?cam=x,y,z,tx,ty,tz (cm): a fixed camera, for links and the visual test. window.madori is the engine, for tests.
view.addEventListener('madori-ready', (e) => {
  const c = q.get('cam')?.split(',').map(Number);
  if (c) e.detail.flyTo({ position: c.slice(0, 3), target: c.slice(3) }, 0);
  else view.go(q.get('view'));
  if (q.has('debug')) { debugPanel(e.detail); window.madoriDebug = debugPanel; }
  window.madori = e.detail;
  window.madoriReady = true;
});

function mount(config, source) {
  config.bindings = normalizeBindings(config.bindings);
  view.config = config;
  view.registry = createRegistry([source], config.bindings);
  document.body.append(view);
  view.updateComplete.then(() => document.getElementById('poster')?.remove());
}

// An address given in the page address (?hass=) is never followed on its own: a link must not be able to send you to a login page. It is shown,
// and you press Connect. The address is remembered only after the login worked, and a remembered one connects at once.
const stored = localStorage.getItem('madori.hass'), fromUrl = q.get('hass'), callback = q.has('auth_callback');
if (q.has('demo') || !(stored || fromUrl || callback || q.has('connect'))) { // the public lab: no Home Assistant address given, so the sample flat
  // the sample flat (examples/sample-flat.yaml): four lamps, and scenes that set them
  const on = (kelvin, pct) => ({ state: 'on', attributes: { brightness: Math.round(pct * 2.55), color_mode: 'color_temp', color_temp_kelvin: kelvin } });
  const evening = { 'light.example_living_ceiling': on(2700, 85), 'light.example_living_floor': on(2400, 100), 'light.example_kitchen_spot': on(4000, 55), 'light.example_bedside': on(2400, 90) };
  const bright = Object.fromEntries(Object.keys(evening).map((id) => [id, on(4000, 100)]));
  const scenes = { 'scene.example_evening': evening, 'scene.example_bright': bright };
  const mock = createMock({ ...evening, ...Object.fromEntries(Object.keys(scenes).map((id) => [id, { state: 'off', attributes: {} }])) });
  const source = { ...mock, act: (id, action, params) => scenes[id]
    ? Promise.all(Object.entries(scenes[id]).map(([l, t]) => mock.set(l, t.state, t.attributes))) : mock.act(id, action, params) };
  mount({
    glb: samePath(q.get('glb'), './sample-flat.glb'),
    poster: document.getElementById('poster')?.src, // painted by the html before any script runs
    // the sample flat sits on the 4th floor of a building facing Place Bellecour, Lyon (exterior.glb, open data): its window wall (y = 0) faces south
    exterior: q.has('noext') ? undefined : { glb: samePath(q.get('ext'), './exterior.glb'), offset: [-600, -8270], floor: 12, rotation: 0, attribution: '© OpenStreetMap contributors (ODbL) · IGN data, Licence Ouverte Etalab 2.0', lat: 45.7578, lon: 4.832, window: [200, 0, 155], time: q.get('time') ?? undefined },
    intro: !(q.has('view') || q.has('cam') || q.has('nointro')),
    quality: { low: q.has('low') ? q.get('low') === '1' : undefined, post: q.has('post') ? q.get('post') === '1' : undefined, pixelRatio: +q.get('dpr') || undefined },
    bindings: Object.fromEntries(Object.keys(evening).map((id) => [id, { effect: 'light', params: { name: id.replace('light.example_', '').replace('_', ' ').replace(/^./, (c) => c.toUpperCase()) } }])),
    scenes: [{ name: 'Evening', entity: 'scene.example_evening' }, { name: 'Bright', entity: 'scene.example_bright' }],
  }, source);
} else {
  document.getElementById('poster')?.remove();
  const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const show = (...nodes) => document.body.replaceChildren(...nodes);
  const say = (e) => show(el('p', { className: 'note', textContent: e.message ?? String(e) }));
  // after the login the library has the address it used (auth.data.hassUrl): that is when it is stored
  const connect = (hassUrl) => fetch('./madori.json').then((r) => { if (!r.ok) throw new Error('madori.json not found next to this page'); return r.json(); })
    .then(async (config) => {
      const auth = await getAuth({ hassUrl }); // goes to the Home Assistant login, or comes back from it
      localStorage.setItem('madori.hass', auth.data.hassUrl);
      mount(config, haSource({ auth }));
    }).catch(say);
  const origin = fromUrl && fromUrl !== stored ? hassOrigin(fromUrl) : null;
  if (callback || stored) connect(callback ? undefined : stored);
  else if (origin) {
    show(el('form', { onsubmit: (e) => { e.preventDefault(); connect(origin); } },
      el('p', { className: 'note', textContent: 'This link asks to connect to a Home Assistant at' }), el('output', { textContent: origin }),
      el('button', { textContent: `Connect to ${new URL(origin).host}` })));
  } else {
    const input = el('input', { id: 'u', type: 'url', required: true, placeholder: 'http://homeassistant.local:8123' });
    show(el('form', { onsubmit: (e) => { e.preventDefault(); const o = hassOrigin(input.value); o ? connect(o) : say(new Error('That is not an http or https address.')); } },
      el('label', { htmlFor: 'u', textContent: 'Home Assistant address' }), input, el('button', { textContent: 'Connect' })));
  }
}
