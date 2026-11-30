// Pure UI logic: no DOM, no lit. Unit-tested with node --test.

export const KELVIN = { min: 2000, max: 6500 };

/** Lamps the viewer knows that have a binding: [{id, entity, position}]. */
export const boundLamps = (lamps, bindings) => lamps.filter((l) => bindings[l.entity]);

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
export const samePath = (value, fallback) => (value && !/^([a-z][a-z0-9+.-]*:|[/\\]{2}|\\)/i.test(value.trim()) ? value : fallback);

/** A Home Assistant address from the page address: its http(s) origin, or null when it is not one. */
export function hassOrigin(value) {
  try { const u = new URL(value); return /^https?:$/.test(u.protocol) ? u.origin : null; } catch { return null; }
}

/** Card config lets you write `light.example_lamp: light` or a full `{effect, params}`. */
export const normalizeBindings = (b = {}) =>
  Object.fromEntries(Object.entries(b).map(([k, v]) => [k, typeof v === 'string' ? { effect: v } : v]));
