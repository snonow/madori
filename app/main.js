// Standalone page, the lab. With no address it shows the sample flat on the in-memory source (./sample-flat.glb, or ?glb=; ?demo forces it);
// ?hass=<url> (remembered) connects to Home Assistant with OAuth, ?connect asks for the address.
// Real setups put their config in ./madori.json next to this page: {glb, lang, bindings, scenes, views, exterior}. ?place: tap your flat on the block
// (docs/exterior.md); ?intro: the street flight first.
import '../card/src/madori-view.js';
import { createRegistry } from '../sources/core.js';
import { createMock } from '../sources/mock.js';
import { haSource } from '../sources/ha.js';
import { debugPanel } from './debug.js';
import { normalizeBindings, samePath, hassOrigin, pieceOf } from '../card/src/logic.js';
import { getAuth, createLongLivedTokenAuth } from 'home-assistant-js-websocket';

const q = new URLSearchParams(location.search);
const view = document.createElement('madori-view');
// ?view=Name or ?cam=x,y,z,tx,ty,tz (cm): a fixed camera, for links and the visual test. window.madori is the engine, for tests.
view.addEventListener('madori-ready', (e) => {
  const c = q.get('cam')?.split(',').map(Number);
  if (c) e.detail.flyTo({ position: c.slice(0, 3), target: c.slice(3) }, 0);
  else view.go(q.get('view'));
  const piece = pieceOf(q.get('piece'));
  if (piece) tryPiece(e.detail, piece, q.get('name'), samePath(q.get('model')));
  if (q.has('debug')) { debugPanel(e.detail); window.madoriDebug = debugPanel; }
  window.madori = e.detail;
  view.tabIndex = -1; view.focus({ preventScroll: true }); // the keyboard works at once (arrows, +, -, Escape)
  // a device that had to lower the picture to stay smooth starts there next time, for a week (this browser only)
  if (!q.has('demo')) e.detail.onQuality?.(({ post, dpr }) => { try { localStorage.setItem('madori.quality', JSON.stringify({ post, pixelRatio: dpr, day: Date.now() })); } catch {} });
  window.madoriReady = true;
});

// ?piece=x,y,w,d,h[,z]&name=[&model=]: the volume a piece of furniture would take (docs/card.md), named, with a button to take it away;
// model, a glb of this page's site: the piece itself in that volume, with a button to turn it (which way a model faces is not known).
function tryPiece(viewer, { at, size }, name, model) {
  const piece = viewer.addPiece({ at, size, model }), [w, d, h] = size, cm = (v) => Math.round(v), fr = document.documentElement.lang === 'fr' || navigator.language.startsWith('fr');
  const tag = Object.assign(document.createElement('div'), { className: 'piece' }), off = Object.assign(document.createElement('button'), { type: 'button', textContent: '×' });
  off.setAttribute('aria-label', fr ? 'Enlever' : 'Remove');
  tag.append(`${name ? `${name.slice(0, 60)} · ` : ''}${cm(Math.max(w, d))} × ${cm(Math.min(w, d))}${h > 3 ? ` × ${cm(h)}` : ''} cm`, off);
  document.body.append(tag);
  off.onclick = () => { piece.dispose(); tag.remove(); };
  piece.loaded.then((ok) => {
    if (!ok || !tag.isConnected) return;
    const turn = Object.assign(document.createElement('button'), { type: 'button', textContent: '↻', onclick: () => piece.turn() });
    turn.setAttribute('aria-label', fr ? 'Tourner' : 'Turn');
    off.before(turn);
  });
  viewer.focus([at[0] - w / 2 - 110, at[1] - d / 2 - 110, w + 220, d + 220], { insets: { top: 90, bottom: 190 }, ms: 0 });
}

// leaving a connected home keeps a picture of it (this browser only) for the next opening. The canvas is only readable right after a draw.
addEventListener('visibilitychange', () => {
  const v = window.madori, canvas = view.shadowRoot?.querySelector('canvas');
  if (document.visibilityState !== 'hidden' || !v || !canvas || !localStorage.getItem('madori.hass') || q.has('demo')) return;
  const off = v.onRender(() => { try { localStorage.setItem('madori.last', canvas.toDataURL('image/jpeg', 0.8)); } catch {} });
  v.highlight(null); // draws once
  off();
});

// madori.json {"variants": {"Today": "./home.glb", "Open island": "./island.glb"}}: other bakes of the same home (a layout to compare), picked from a
// list; ?variant=<name> links to one. Each is a page load: nothing of the last one stays in memory on a phone.
function variants(config) {
  const all = Object.entries(config.variants ?? {}).filter(([, glb]) => samePath(glb));
  if (all.length < 2) return;
  const now = all.find(([name]) => name === q.get('variant')) ?? all.find(([, glb]) => glb === config.glb) ?? all[0];
  config.glb = now[1];
  const pick = Object.assign(document.createElement('select'), { className: 'variants', ariaLabel: config.lang === 'fr' ? 'Version de la maison' : 'Version of the home' });
  pick.append(...all.map(([name]) => new Option(name, name, false, name === now[0])));
  pick.onchange = () => { const u = new URL(location); u.searchParams.set('variant', pick.value); location.assign(u); };
  document.body.append(pick);
}

function mount(config, source, assetUrl) {
  variants(config);
  config.bindings = normalizeBindings(config.bindings);
  Object.assign(config, { place: q.has('place'), intro: q.has('intro') || config.intro });
  if (!q.has('demo')) try { const { day, ...kept } = JSON.parse(localStorage.getItem('madori.quality')) ?? {}; if (Date.now() - day < 7 * 86400e3) config.quality = { ...kept, ...config.quality }; } catch {}
  view.config = config;
  if (source.ask) view.ask = (text) => source.ask(text, config.lang);
  if (assetUrl) view.assetUrl = assetUrl;
  view.registry = createRegistry([source], config.bindings);
  document.body.append(view);
  const poster = document.getElementById('poster');
  if (poster?.className !== 'last') view.updateComplete.then(() => poster?.remove());
  else view.addEventListener('madori-ready', () => setTimeout(() => poster.remove(), 150)); // past the first drawn frames
}

// An address given in the page address (?hass=) is never followed on its own: a link must not be able to send you to a login page. It is shown,
// and you press Connect. The address is remembered only after the login worked, and a remembered one connects at once.
const stored = localStorage.getItem('madori.hass'), fromUrl = q.get('hass'), callback = q.has('auth_callback');
// The setup's own madori.json may name the Home Assistant ({"hass": url}): it is served next to the page by the same owner, so it is followed.
const setup = q.has('demo') ? null : fetch('./madori.json'); // asked once, for the address below and for the config
const own = q.has('demo') || stored || fromUrl || callback || q.has('connect') ? null
  : hassOrigin(await setup.then((r) => (r.ok ? r.clone().json() : null)).then((c) => c?.hass).catch(() => null));
if (q.has('demo') || !(stored || fromUrl || callback || q.has('connect') || own)) { // the public lab: no Home Assistant address given, so the sample flat
  // the sample flat (examples/sample-flat.yaml): five lamps, a camera (its stream is the poster, a still) and a motion sensor that comes and goes
  const on = (kelvin, pct) => ({ state: 'on', attributes: { brightness: Math.round(pct * 2.55), color_mode: 'color_temp', color_temp_kelvin: kelvin } });
  const poster = document.getElementById('poster')?.src; // painted by the html before any script runs
  const lamps = { 'light.example_living_ceiling': on(2700, 85), 'light.example_living_floor': on(2400, 100), 'light.example_kitchen_spot': on(4000, 55), 'light.example_bedside': on(2400, 90), 'light.example_bath_ceiling': { state: 'off', attributes: {} } };
  const mock = createMock({ ...lamps, 'camera.example_living': { state: 'idle', attributes: { entity_picture: poster } }, 'binary_sensor.example_bedroom_motion': { state: 'on', attributes: { device_class: 'motion' } }, 'sensor.example_bedroom_light': { state: '42', attributes: { unit_of_measurement: 'lx' } }, 'binary_sensor.example_sink_leak': { state: 'off', attributes: { device_class: 'moisture' } }, 'fan.example_bedroom': { state: 'on', attributes: { percentage: 40, oscillating: false, preset_mode: 'manual', preset_modes: ['auto', 'manual'] } },
      'switch.example_fan_night': { state: 'off', attributes: {} }, 'sensor.example_fan_pm25': { state: '4', attributes: { unit_of_measurement: 'µg/m³' } } });
  let moving = true; // a fixed ?time= is a fixed picture (the visual test): the sensor stays on
  if (!q.has('time')) setInterval(() => mock.set('binary_sensor.example_bedroom_motion', (moving = !moving) ? 'on' : 'off'), 6000);
  const named = (id) => ({ effect: 'light', params: { name: id.replace('light.example_', '').replace('_', ' ').replace(/^./, (c) => c.toUpperCase()) } });
  const warm = (pct, kelvin = 2400) => ({ brightness_pct: pct, color_temp_kelvin: kelvin });
  mount({
    glb: samePath(q.get('glb'), './sample-flat.glb'),
    poster,
    // the sample flat sits on the 4th floor of a building facing Place Bellecour, Lyon (exterior.glb, open data): its window wall (y = 0) faces south;
    // a flat on each side of it in the same building (neighbours)
    exterior: { glb: q.has('noext') ? undefined : samePath(q.get('ext'), './exterior.glb'), offset: [-600, -8320], floor: 12, rotation: 0, neighbours: [[-505, -5, 500, 560], [655, -5, 500, 560]], attribution: '© OpenStreetMap contributors (ODbL) · IGN data, Licence Ouverte Etalab 2.0', lat: 45.7578, lon: 4.832, time: q.get('time') ?? undefined },
    quality: { low: q.has('low') ? q.get('low') === '1' : undefined, post: q.has('post') ? q.get('post') === '1' : undefined, pixelRatio: +q.get('dpr') || undefined },
    bindings: {
      ...Object.fromEntries(Object.keys(lamps).map((id) => [id, named(id)])),
      'fan.example_bedroom': { effect: 'fan', params: { name: 'Bedroom fan', at: [300, 500, 90] } },
      'switch.example_fan_night': { effect: 'tint', params: { name: 'Night mode', of: 'fan.example_bedroom' } },
      'sensor.example_fan_pm25': { effect: 'label', params: { name: 'PM2.5', of: 'fan.example_bedroom' } },
      'camera.example_living': { effect: 'camera', params: { name: 'Living room', at: [20, 285, 220], look: [300, 40], fov: 80, range: 420 } },
      'sensor.example_bedroom_light': { effect: 'label', params: { name: 'Light level', of: 'binary_sensor.example_bedroom_motion' } },
      'binary_sensor.example_sink_leak': { effect: 'presence', params: { name: 'Sink leak', icon: 'leak', at: [620, 40, 15] } },
      'binary_sensor.example_bedroom_motion': { effect: 'presence', params: { name: 'Bedroom motion', at: [20, 535, 220], look: [400, 330], fov: 100, range: 420 } },
    },
    scenes: [
      { name: 'Evening', lights: { 'light.example_living_ceiling': warm(45, 2700), 'light.example_living_floor': warm(80), 'light.example_kitchen_spot': false, 'light.example_bedside': warm(60) } },
      { name: 'Cinema', lights: { 'light.example_living_ceiling': false, 'light.example_living_floor': warm(15, 2200), 'light.example_kitchen_spot': false, 'light.example_bedside': false } },
      { name: 'Bright', lights: Object.fromEntries(Object.keys(lamps).map((id) => [id, warm(100, 4000)])) },
    ],
  }, mock);
} else {
  document.querySelector('#poster:not(.last)')?.remove(); // the last view (index.html) stays until the home is drawn
  const el = (tag, props, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const show = (...nodes) => document.body.replaceChildren(...nodes);
  const say = (e) => show(el('p', { className: 'note', textContent: e.message ?? String(e) }));
  // after the login the library has the address it used (auth.data.hassUrl): that is when it is stored
  // Staying signed in: only for the Home Assistant that madori.json itself names (the owner's own setup, on the owner's origin). Any other
  // address (?hass=, typed in) keeps its tokens in memory, as before (docs/security-review.md).
  const TOKENS = 'madori.tokens', forget = () => { localStorage.removeItem(TOKENS); localStorage.removeItem('madori.last'); };
  const kept = (config) => {
    const mine = hassOrigin(config.hass);
    return mine ? {
      loadTokens: async () => { try { const t = JSON.parse(localStorage.getItem(TOKENS)); return t?.hassUrl === mine ? t : null; } catch { return null; } },
      saveTokens: (t) => (t?.hassUrl === mine ? localStorage.setItem(TOKENS, JSON.stringify(t)) : forget()),
    } : {};
  };
  // Optional token.json ({"token": "..."}) next to the page: a long-lived token, for a host that already keeps this page behind its own
  // login. Sent only to the Home Assistant that madori.json names, never to one from ?hass= or typed in.
  const fileToken = async (hassUrl, config) => {
    const mine = hassOrigin(config.hass);
    if (!mine || (hassUrl && hassOrigin(hassUrl) !== mine)) return null;
    const token = await fetch('./token.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => j?.token).catch(() => null);
    return token ? createLongLivedTokenAuth(mine, token) : null;
  };
  const signIn = async (hassUrl, config) => {
    const direct = await fileToken(hassUrl, config);
    if (direct) { if (q.has('auth_callback')) history.replaceState(null, '', location.pathname); return direct; }
    const auth = await getAuth({ hassUrl, ...kept(config) });
    // the code in the address is spent: a reload must not send it again
    if (q.has('auth_callback')) history.replaceState(null, '', location.pathname);
    try { if (auth.expired) await auth.refreshAccessToken(); } catch (e) {
      if (e !== 2) throw e; // 2 = ERR_INVALID_AUTH: the session was revoked, sign in again
      forget(); return getAuth({ hassUrl: hassUrl ?? auth.data.hassUrl, ...kept(config) });
    }
    return auth;
  };
  const connect = (hassUrl) => (setup ?? fetch('./madori.json')).then((r) => { if (!r.ok) throw new Error('madori.json not found next to this page'); return r.json(); })
    .then(async (config) => {
      const auth = await signIn(hassUrl, config); // a kept session, or the Home Assistant login and back
      localStorage.setItem('madori.hass', auth.data.hassUrl);
      mount(config, haSource({ auth }), (path) => new URL(path, auth.data.hassUrl).href);
    }).catch(say);
  const origin = fromUrl && fromUrl !== stored ? hassOrigin(fromUrl) : null;
  if (callback || stored || own) connect(callback ? undefined : stored ?? own);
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
