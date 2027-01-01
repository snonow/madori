// Source interface + effect mapping. A source is any object with:
//   subscribe(cb: (things: Thing[]) => void) => unsubscribe
//   act(id, action, params?) => Promise<void>
// Things whose state changed are pushed to cb (the first call carries everything).

/** @typedef {{id: string, state: string, attributes: Record<string, any>}} Thing */
/** @typedef {{effect: 'light'|'glow'|'tint'|'label'|'presence'|'camera'|'fan'|'choice', params?: Record<string, any>}} Binding */

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/** Color temperature to linear-ish RGB in 0-1 (Tanner Helland approximation, valid 1000-40000 K). */
export function kelvinToRgb(k) {
  const t = Math.min(40000, Math.max(1000, k)) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [r, g, b].map((v) => clamp01(v / 255));
}

/** HA hs_color ([0-360], [0-100]) to RGB 0-1, at full value. */
export function hsToRgb([h, s]) {
  const sat = s / 100;
  const f = (n) => { const k = (n + h / 60) % 6; return 1 - sat * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)];
}

/**
 * Pure: a thing plus its binding becomes render params.
 * Every effect also carries `available` (false while the entity is unavailable or unknown).
 * light    -> {on, intensity 0-1, rgb [0-1]^3}
 * glow     -> {on, intensity, rgb}            (binary sensor lighting something up)
 * presence -> {present}
 * tint     -> {on, rgb}
 * label    -> {text}                          (state + unit)
 * fan      -> {on, speed 0-100, oscillating: boolean | undefined when the fan cannot}
 *              (+ {preset, presets} when it has modes)
 * choice   -> {value, options}                (a select or a number with params.options)
 * camera   -> {picture}                       (entity_picture: a still through Home Assistant's camera proxy, relative to its origin)
 * @param {Thing} thing @param {Binding} binding
 */
export function effectFor(thing, binding) {
  return { ...effectOf(thing, binding), available: !['unavailable', 'unknown'].includes(thing.state) };
}

function effectOf(thing, binding) {
  const { state, attributes: a = {} } = thing;
  const on = state === 'on';
  const p = binding.params ?? {};
  switch (binding.effect) {
    case 'light': {
      let rgb = [1, 1, 1];
      if (a.color_mode === 'color_temp' && a.color_temp_kelvin) rgb = kelvinToRgb(a.color_temp_kelvin);
      else if (a.rgb_color) rgb = a.rgb_color.map((v) => v / 255);
      else if (a.hs_color) rgb = hsToRgb(a.hs_color);
      else if (a.color_temp_kelvin) rgb = kelvinToRgb(a.color_temp_kelvin);
      const intensity = on ? (a.brightness == null ? 1 : clamp01(a.brightness / 255)) : 0;
      return { on, intensity, rgb };
    }
    case 'glow': return { on, intensity: on ? (p.intensity ?? 1) : 0, rgb: p.rgb ?? [1, 1, 1] };
    case 'tint': return { on, rgb: p.rgb ?? [1, 1, 1] };
    case 'presence': return { present: on };
    case 'camera': return { picture: a.entity_picture };
    case 'fan': return { on, speed: on ? (a.percentage ?? 100) : 0, oscillating: a.oscillating, ...(a.preset_modes ? { preset: a.preset_mode, presets: a.preset_modes } : {}) };
    case 'choice': return { value: state, options: (p.options ?? a.options ?? []).map(String) };
    case 'label': {
      const unit = a.unit_of_measurement;
      return { text: unit ? `${state} ${unit}` : state };
    }
    default: throw new Error(`unknown effect: ${binding.effect}`);
  }
}

/**
 * Registry: many sources, one binding table {thingId: Binding}.
 * subscribe(cb) calls cb({thingId: effectParams}) for bound things that changed.
 */
export function createRegistry(sources, bindings) {
  const owner = new Map(); // thing id -> source that last reported it
  return {
    subscribe(cb) {
      const offs = sources.map((src) => src.subscribe((things) => {
        const out = {};
        for (const t of things) {
          owner.set(t.id, src);
          if (bindings[t.id]) out[t.id] = effectFor(t, bindings[t.id]);
        }
        if (Object.keys(out).length) cb(out);
      }));
      return () => offs.forEach((off) => off());
    },
    /** cb(status) from every source that reports one (Home Assistant: 'online' | 'offline'). */
    onStatus(cb) { const offs = sources.map((src) => src.onStatus?.(cb)); return () => offs.forEach((off) => off?.()); },
    act(id, action, params) {
      const src = owner.get(id);
      if (!src) throw new Error(`unknown thing: ${id}`);
      return src.act(id, action, params);
    },
  };
}
