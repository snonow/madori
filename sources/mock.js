// In-memory source for tests and the public demo. Same shape as ha.js.
const DEMO = {
  'light.example_ceiling': { state: 'on', attributes: { brightness: 255, color_mode: 'color_temp', color_temp_kelvin: 3000 } },
  'light.example_lamp': { state: 'off', attributes: {} },
  'binary_sensor.example_motion': { state: 'off', attributes: { device_class: 'motion' } },
  'sensor.example_temperature': { state: '21.5', attributes: { unit_of_measurement: '°C' } },
};

export function createMock(initial = DEMO) {
  const things = new Map(Object.entries(initial).map(([id, t]) => [id, { id, state: t.state, attributes: { ...t.attributes } }]));
  const subs = new Set();
  const emit = (changed) => subs.forEach((cb) => cb(changed.map((t) => structuredClone(t))));
  return {
    subscribe(cb) {
      subs.add(cb);
      cb([...things.values()].map((t) => structuredClone(t)));
      return () => subs.delete(cb);
    },
    async act(id, action, params = {}) {
      const t = things.get(id);
      if (!t) throw new Error(`unknown thing: ${id}`);
      // a fan: oscillation changes nothing else; a speed turns it on
      if (action === 'oscillate') { t.attributes.oscillating = params.oscillating; return emit([t]); }
      if (action === 'set_percentage') { t.state = params.percentage > 0 ? 'on' : 'off'; t.attributes.percentage = params.percentage; return emit([t]); }
      if (action === 'set_preset_mode') { t.attributes.preset_mode = params.preset_mode; return emit([t]); }
      if (action === 'select_option') { t.state = params.option; return emit([t]); }
      if (action === 'set_value') { t.state = String(params.value); return emit([t]); }
      const on = action === 'toggle' ? t.state !== 'on' : action === 'turn_on';
      t.state = on ? 'on' : 'off';
      if (on) {
        if (params.brightness_pct != null) t.attributes.brightness = Math.round(params.brightness_pct * 255 / 100);
        if (params.color_temp_kelvin) Object.assign(t.attributes, { color_temp_kelvin: params.color_temp_kelvin, color_mode: 'color_temp' });
        if (params.hs_color) Object.assign(t.attributes, { hs_color: params.hs_color, color_mode: 'hs' });
      }
      emit([t]);
    },
    /** Test/demo helper: set a sensor or any state from outside. */
    set(id, state, attributes = {}) {
      const t = things.get(id) ?? { id, state, attributes: {} };
      things.set(id, t);
      t.state = state;
      Object.assign(t.attributes, attributes);
      emit([t]);
    },
  };
}
