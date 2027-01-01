// Pure UI logic: no DOM, no lit. Unit-tested with node --test.

export const KELVIN = { min: 2000, max: 6500 };

/** Lamps the viewer knows that have a binding: [{id, entity, position}]. */
export const boundLamps = (lamps, bindings) => lamps.filter((l) => bindings[l.entity]);

/** The white presets of a lamp's sheet: one tap sets warmth and brightness together. */
export const WHITES = [
  { id: 'relax', kelvin: 2250, brightness: 55 }, { id: 'read', kelvin: 2900, brightness: 100 },
  { id: 'focus', kelvin: 4300, brightness: 100 }, { id: 'energize', kelvin: 6300, brightness: 100 },
];

/**
 * User gesture -> [action, params] for registry.act.
 * kinds: toggle | brightness (0-100) | kelvin | hue (0-360)
 */
export function actionFor(kind, value) {
  switch (kind) {
    case 'off': return ['turn_off', {}];
    case 'on': return ['turn_on', {}];
    case 'brightness': return ['turn_on', { brightness_pct: Math.max(1, Math.min(100, Math.round(value))) }];
    case 'kelvin': return ['turn_on', { color_temp_kelvin: Math.max(KELVIN.min, Math.min(KELVIN.max, Math.round(value))) }];
    case 'speed': return value > 0 ? ['set_percentage', { percentage: Math.min(100, Math.round(value)) }] : ['turn_off', {}];
    case 'oscillate': return ['oscillate', { oscillating: !!value }];
    case 'preset': return ['set_preset_mode', { preset_mode: value }];
    case 'select': return ['select_option', { option: value }];
    case 'number': return ['set_value', { value: Number(value) }];
    case 'hue': return ['turn_on', { hs_color: [((Math.round(value) % 360) + 360) % 360, 100] }];
    default: throw new Error(`unknown action kind: ${kind}`);
  }
}

/**
 * Fold registry effects into per-entity UI state, keeping the last good value.
 * state: {[entity]: {on, intensity, rgb}}
 */
export const mergeEffects = (state, effects) => ({ ...state, ...effects });

/**
 * One discriminated status for the whole view (no parallel booleans).
 *   loading -> viewer or first data not there yet
 *   error   -> viewer failed to start (retry)
 *   empty   -> viewer up, but no lamp has a binding (nothing to control)
 *   ready   -> normal
 */
export function viewStatus({ viewer, error, lamps }) {
  if (error) return { status: 'error', message: String(error.message ?? error) };
  if (!viewer) return { status: 'loading' };
  if (!lamps.length) return { status: 'empty' };
  return { status: 'ready' };
}

/** Sheet readout for a lamp. */
export function sheetModel(effect) {
  const on = !!effect?.on;
  return { on, brightness: on ? Math.round((effect.intensity ?? 1) * 100) : 0 };
}

/** Screen position for a hotspot from viewer.project, clamped out of view when behind the camera. */
export function hotspotStyle(p, margin = 0) {
  if (!p?.visible) return { visible: false, x: 0, y: 0 };
  return { visible: true, x: Math.round(p.x) - margin, y: Math.round(p.y) - margin };
}

export const rgbCss = (rgb = [1, 1, 1]) => `rgb(${rgb.map((v) => Math.round(v * 255)).join(' ')})`;

/** Seconds of camera flight; 0 under reduced motion. */
export const flightMs = (reduced, ms = 900) => (reduced ? 0 : ms);

/** A url taken from the page address may only be a same-origin relative path: no scheme, no `//host`, no backslash. Anything else gives `fallback`. */
export const samePath = (value, fallback) => (value && typeof value === 'string' && !/[\x00-\x1f]|^\s*([a-z][a-z0-9+.-]*:|[/\\]{2}|\\)/i.test(value) ? value : fallback);

/** A Home Assistant address from the page address: its http(s) origin, or null when it is not one. */
export function hassOrigin(value) {
  try { const u = new URL(value); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; }
}

/** Card config lets you write `light.example_lamp: light` or a full `{effect, params}`. */
export const normalizeBindings = (b = {}) =>
  Object.fromEntries(Object.entries(b).map(([k, v]) => [k, typeof v === 'string' ? { effect: v } : v]));

/** The room a plan point [x, y] (cm) is in: the room whose rect holds it, else the nearest one (a lamp on a wall). */
export function roomOf([x, y], rooms) {
  const d = ({ rect: [x0, y0, w, h] }) => Math.hypot(Math.max(x0 - x, 0, x - x0 - w), Math.max(y0 - y, 0, y - y0 - h));
  return rooms.reduce((best, r) => (!best || d(r) < d(best) ? r : best), null)?.name ?? null;
}

/**
 * The hierarchy (home -> rooms -> zones -> devices; the one floor of a flat is skipped): a rect with `parent` is a zone of that room.
 * topRoom: the room a rect belongs to. within: rect `name` is `area` or one of its zones. crumbs: the path to a rect, [room] or [room, zone].
 */
export const topRoom = (name, rooms) => rooms.find((r) => r.name === name)?.parent ?? name;
export const within = (name, area, rooms) => name === area || rooms.find((r) => r.name === name)?.parent === area;
export const crumbs = (name, rooms) => (topRoom(name, rooms) === name ? [name] : [topRoom(name, rooms), name]);
export const zonesOf = (name, rooms) => rooms.filter((r) => r.parent === name).map((r) => r.name);
/** A tap on rect `hit` while `current` is selected: inside the selected room it picks that zone (or the room again), elsewhere the whole room. */
export const tapRoom = (hit, current, rooms) => (current && within(hit, topRoom(current, rooms), rooms) ? hit : topRoom(hit, rooms));

/** A group of lights as one: on when any is on, brightness = mean of the lit ones, how many answer at all. */
export function groupModel(effects) {
  const live = effects.filter((fx) => fx && fx.available !== false), lit = live.filter((fx) => fx.on);
  const brightness = lit.length ? Math.round(lit.reduce((s, fx) => s + (fx.intensity ?? 1), 0) / lit.length * 100) : 0;
  return { on: lit.length > 0, brightness, count: effects.length, lit: lit.length, available: live.length };
}

/**
 * A scene -> the calls that play it. Either a Home Assistant scene ({entity}) or the lights it sets ({lights: {entity: false | turn_on params}}),
 * which needs no scene in Home Assistant. `all off` is {off: true} over every bound light.
 */
export function sceneCalls(scene, lights) {
  if (scene.entity) return [[scene.entity, 'turn_on', {}]];
  if (scene.off) return lights.map((e) => [e, 'turn_off', {}]);
  return Object.entries(scene.lights ?? {}).map(([e, p]) => (p ? [e, 'turn_on', p] : [e, 'turn_off', {}]));
}

/** The colours a scene will give, for its preview dot: [{kelvin} | {hue}], none for a Home Assistant scene (not known here). */
export function sceneTones(scene) {
  return Object.values(scene.lights ?? {}).filter(Boolean)
    .map((p) => (p.hs_color ? { hue: p.hs_color[0] } : { kelvin: p.color_temp_kelvin ?? 2700 }));
}

/** Looks that give each lamp of the selection its own colour, in turn: hs colours and one brightness. */
export const THEMES = [
  { id: 'galaxy', brightness: 45, hs: [[268, 90], [232, 85], [305, 70], [212, 80]] },
  { id: 'sunset', brightness: 60, hs: [[18, 95], [340, 72], [36, 90], [292, 55]] },
  { id: 'aurora', brightness: 55, hs: [[158, 80], [192, 85], [262, 68], [128, 60]] },
];

export { rgbToHs, wheelHs, wheelXY } from './wheel.js';

/**
 * The air of a place: mean temperature and humidity and the air quality word, from the readings bound with params.measure
 * ('temperature' | 'humidity' | 'air'). `where(at)` keeps the readings of one room; a reading without `at` stands where its params.of does.
 */
export function climate(bindings, fx, where = () => true) {
  const got = { temperature: [], humidity: [], air: [] };
  for (const [entity, b] of Object.entries(bindings)) {
    const m = b.params?.measure, v = fx[entity], at = b.params?.at ?? bindings[b.params?.of]?.params?.at;
    if (got[m] && v && v.available !== false && v.text != null && where(at)) got[m].push(String(v.text));
  }
  const mean = (list, digits) => {
    const n = list.map((t) => parseFloat(t)).filter(Number.isFinite);
    return n.length ? { value: (n.reduce((a, x) => a + x, 0) / n.length).toFixed(digits), unit: list[0].replace(/^[-\d.,\s]+/, '') } : null;
  };
  return { temperature: mean(got.temperature, 1), humidity: mean(got.humidity, 0), air: got.air[0] ?? null };
}

/** UI strings; the language is the config's `lang` (the yaml's language), else the browser's, else English. */
const STRINGS = {
  en: { lights: (n, lit) => `${n} light${n > 1 ? 's' : ''}${n > 1 ? ` · ${lit} on` : ''}`, on: 'On', off: 'Off', brightness: 'Brightness', white: 'Warm ↔ cool white',
    colour: 'Colour', hues: ['Red', 'Amber', 'Yellow', 'Green', 'Blue', 'Violet', 'Pink'], allOff: 'All off', time: 'Time of day', now: 'Back to now', close: 'Close', loading: 'Loading your home…', unavailable: 'Unavailable right now',
    offline: 'Home Assistant is unreachable. Showing the last known state.', noReply: (n) => `${n} light${n > 1 ? 's' : ''} did not respond.`, retry: 'Try again',
    camera: 'Camera', live: 'Live', still: 'Still image', streamError: 'The camera stream did not load.', motion: 'Motion', clear: 'Clear', startError: "Couldn't start the 3D view",
    empty: 'No lights are connected yet', emptyHint: 'Add a binding for each lamp in the card configuration.', place: 'Tap your flat on the block. Then copy this into the config:',
    home: 'Home', turn: 'Turn the view', zoom: 'Zoom', zoomIn: 'Zoom in', zoomOut: 'Zoom out', askWait: 'Asking the house…', askSlow: 'Still waiting for Home Assistant…', rooms: 'Rooms', whites: { relax: 'Relax', read: 'Read', focus: 'Concentrate', energize: 'Energise' }, fan: 'Fan', speed: 'Speed', oscillate: 'Oscillation', more: 'Details in Home Assistant', themes: { galaxy: 'Galaxy', sunset: 'Sunset', aurora: 'Aurora' }, wheel: 'Drag a lamp on the colours', wheelHint: 'Drag a lamp; drop it on another to link them', wheelGroup: 'Together:', wheelSplit: 'Take out', sensor: 'Sensor', leak: 'Leak detected', dry: 'Dry', seen: 'Motion seen', battery: 'Battery', air_in: 'Air', ask: 'Ask your home', askHint: 'Turn on the living room lights', send: 'Send', askFail: 'No answer from Home Assistant.', homeLink: 'Back to the dashboard', mode: 'Mode', air: 'Air and filters', values: { auto: 'Auto', manual: 'Manual', good: 'Good', fair: 'Fair', poor: 'Poor', very_poor: 'Very poor', severe: 'Severe' }, fixtures: (n) => `${n} fixture${n > 1 ? 's' : ''}, not connected` },
  fr: { lights: (n, lit) => `${n} lumière${n > 1 ? 's' : ''}${n > 1 ? ` · ${lit} allumée${lit > 1 ? 's' : ''}` : ''}`, on: 'Allumé', off: 'Éteint', brightness: 'Luminosité',
    white: 'Blanc chaud ↔ froid', colour: 'Couleur', hues: ['Rouge', 'Ambre', 'Jaune', 'Vert', 'Bleu', 'Violet', 'Rose'], allOff: 'Tout éteindre', time: 'Heure du jour', now: 'Revenir à maintenant', close: 'Fermer',
    loading: 'Chargement du logement…', unavailable: 'Indisponible pour le moment', offline: 'Home Assistant est injoignable. Dernier état connu affiché.',
    noReply: (n) => `${n} lumière${n > 1 ? 's n’ont' : ' n’a'} pas répondu.`, retry: 'Réessayer', camera: 'Caméra', live: 'Direct', still: 'Image fixe',
    streamError: 'Le flux de la caméra ne s’est pas chargé.', motion: 'Mouvement', clear: 'Calme', startError: 'La vue 3D n’a pas pu démarrer',
    empty: 'Aucune lumière connectée', emptyHint: 'Ajoutez une liaison par lampe dans la configuration de la carte.', place: 'Touchez votre logement sur l’immeuble, puis copiez ceci dans la configuration :',
    home: 'Maison', turn: 'Tourner la vue', zoom: 'Zoom', zoomIn: 'Zoomer', zoomOut: 'Dézoomer', askWait: 'Je demande à la maison…', askSlow: 'Home Assistant met du temps à répondre…', rooms: 'Pièces', whites: { relax: 'Détente', read: 'Lecture', focus: 'Concentration', energize: 'Énergie' }, fan: 'Ventilateur', speed: 'Vitesse', oscillate: 'Oscillation', more: 'Détails dans Home Assistant', themes: { galaxy: 'Galaxie', sunset: 'Crépuscule', aurora: 'Aurore' }, wheel: 'Glisse une lampe sur les couleurs', wheelHint: 'Glisse une lampe ; pose-la sur une autre pour les réunir', wheelGroup: 'Ensemble :', wheelSplit: 'Séparer', sensor: 'Capteur', leak: 'Fuite détectée', dry: 'Au sec', seen: 'Mouvement détecté', battery: 'Pile', air_in: 'Air', ask: 'Demander à la maison', askHint: 'Allume les lumières du salon', send: 'Envoyer', askFail: 'Home Assistant n’a pas répondu.', homeLink: 'Retour à l’accueil', mode: 'Mode', air: 'Air et filtres', values: { auto: 'Auto', manual: 'Manuel', good: 'Bon', fair: 'Moyen', poor: 'Mauvais', very_poor: 'Très mauvais', severe: 'Sévère' }, fixtures: (n) => `${n} luminaire${n > 1 ? 's' : ''} non connecté${n > 1 ? 's' : ''}` },
};
export const strings = (lang) => STRINGS[lang?.slice(0, 2)] ?? STRINGS.en;

/** ?piece=x,y,w,d,h[,z] (cm: the centre on the plan, then the size): a piece of furniture to try in the flat; null when it is not one. */
export function pieceOf(text) {
  const n = (text ?? '').split(',').map(Number);
  if (n.length < 5 || n.length > 6 || !n.every(Number.isFinite)) return null;
  const [x, y, w, d, h, z = 0] = n;
  return [w, d, h].every((v) => v > 0 && v <= 1000) && z >= 0 && z <= 1000 ? { at: [x, y, z], size: [w, d, h] } : null;
}
