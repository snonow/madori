// Standalone page. ?demo uses the in-memory source; otherwise ?hass=<url> (remembered) with OAuth.
// Real setups put their config in ./madori.json next to this page: {glb, bindings, scenes, views}.
import '../card/src/madori-view.js';
import { createRegistry } from '../sources/core.js';
import { createMock } from '../sources/mock.js';
import { haSource } from '../sources/ha.js';
import { normalizeBindings } from '../card/src/logic.js';

const q = new URLSearchParams(location.search);
const view = document.createElement('madori-view');

function mount(config, source) {
  config.bindings = normalizeBindings(config.bindings);
  view.config = config;
  view.registry = createRegistry([source], config.bindings);
  document.body.append(view);
}

if (q.has('demo')) {
  const mock = createMock();
  mock.set('scene.example_evening', 'off');
  mock.set('scene.example_bright', 'off');
  mount({
    glb: '',
    bindings: { 'light.example_ceiling': 'light', 'light.example_lamp': 'light' },
    scenes: [{ name: 'Evening', entity: 'scene.example_evening' }, { name: 'Bright', entity: 'scene.example_bright' }],
    stub: { // only the stand-in viewer reads this; the real engine takes lamps from the GLB
      views: { Living: { position: [0, 5, 7], target: [0, 0, 0] }, Hall: { position: [5, 3, 1], target: [2, 0, -2] } },
      lamps: [{ id: 'ceiling', entity: 'light.example_ceiling', position: [-1.5, 1, -1] }, { id: 'lamp', entity: 'light.example_lamp', position: [2, 0.5, 1] }],
    },
  }, mock);
} else {
  const hassUrl = q.get('hass') ?? localStorage.getItem('madori.hass');
  if (!hassUrl) {
    document.body.innerHTML = `<form><label for=u>Home Assistant address</label><input id=u name=hass type=url required placeholder="http://homeassistant.local:8123"><button>Connect</button></form>`;
  } else {
    localStorage.setItem('madori.hass', hassUrl);
    fetch('./madori.json').then((r) => { if (!r.ok) throw new Error('madori.json not found next to this page'); return r.json(); })
      .then((config) => mount(config, haSource({ hassUrl })))
      .catch((e) => { document.body.textContent = e.message; });
  }
}
