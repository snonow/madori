// Home Assistant source. Two auth modes:
//   haSource({ connection })            inside a Lovelace card (hass.connection)
//   haSource({ auth })                  anything from getAuth() / createLongLivedTokenAuth()
//   haSource({ hassUrl })               standalone page: OAuth via getAuth({hassUrl})
import { getAuth, createConnection, subscribeEntities, callService } from 'home-assistant-js-websocket';

// Predicted state after a service call, applied until HA confirms (or the call fails).
function predict(t, action, p) {
  const attributes = { ...t.attributes };
  if (action === 'oscillate') return { ...t, attributes: { ...attributes, oscillating: p.oscillating } };
  if (action === 'set_percentage') return { ...t, state: p.percentage > 0 ? 'on' : 'off', attributes: { ...attributes, percentage: p.percentage } };
  if (action === 'set_preset_mode') return { ...t, state: 'on', attributes: { ...attributes, preset_mode: p.preset_mode } };
  if (action === 'select_option') return { ...t, state: p.option };
  if (action === 'set_value') return { ...t, state: String(p.value) };
  const on = action === 'toggle' ? t.state !== 'on' : action === 'turn_on';
  if (on) {
    if (p.brightness_pct != null) attributes.brightness = Math.round(p.brightness_pct * 255 / 100);
    if (p.color_temp_kelvin) Object.assign(attributes, { color_temp_kelvin: p.color_temp_kelvin, color_mode: 'color_temp' });
    if (p.hs_color) Object.assign(attributes, { hs_color: p.hs_color, color_mode: 'hs' });
  }
  return { ...t, state: on ? 'on' : 'off', attributes };
}

export function haSource({ connection, auth, hassUrl } = {}) {
  const things = new Map();
  const subs = new Set();
  let conn; // Promise<Connection>, opened on first subscribe/act
  const connect = () => (conn ??= (async () => {
    if (connection) return connection;
    return createConnection({ auth: auth ?? (await getAuth({ hassUrl })) });
  })());
  const emit = (changed) => changed.length && subs.forEach((cb) => cb(changed.map((t) => structuredClone(t))));
  let unsubHA, status = 'connecting';
  const watchers = new Set(), setStatus = (s) => { if (s !== status) { status = s; watchers.forEach((cb) => cb(s)); } };

  // 'online' | 'offline': the library reconnects by itself, the view says what it shows meanwhile (the last known states)
  const start = () => connect().then((c) => {
    setStatus('online');
    c.addEventListener('ready', () => setStatus('online'));
    c.addEventListener('disconnected', () => setStatus('offline'));
    unsubHA = subscribeEntities(c, (entities) => {
      const changed = [];
      for (const [id, e] of Object.entries(entities)) {
        const prev = things.get(id);
        if (prev && prev.state === e.state && JSON.stringify(prev.attributes) === JSON.stringify(e.attributes)) continue;
        const t = { id, state: e.state, attributes: e.attributes };
        things.set(id, t);
        changed.push(t);
      }
      emit(changed);
    });
  }, () => setStatus('offline'));

  return {
    subscribe(cb) {
      subs.add(cb);
      if (things.size) cb([...things.values()].map((t) => structuredClone(t)));
      if (subs.size === 1) start();
      return () => {
        subs.delete(cb);
        if (!subs.size) { unsubHA?.(); unsubHA = undefined; }
      };
    },
    /** cb('online' | 'offline') on every change, and at once with the current one when known. */
    onStatus(cb) { watchers.add(cb); if (status !== 'connecting') cb(status); return () => watchers.delete(cb); },
    /** A sentence for Home Assistant Assist; resolves to what it answers. */
    ask: async (text, language) => (await (await connect()).sendMessagePromise({ type: 'conversation/process', text, language })).response?.speech?.plain?.speech,
    /** Close the connection if this source opened it (not for a borrowed hass.connection). */
    close: async () => { if (!connection) (await conn)?.close(); },
    async act(id, action, params = {}) {
      const [domain] = id.split('.');
      const before = things.get(id);
      const guess = before && predict(before, action, params);
      if (guess) { things.set(id, guess); emit([guess]); }
      try {
        const c = await connect();
        const { brightness_pct, color_temp_kelvin, hs_color } = params;
        const data = action === 'turn_on' ? { brightness_pct, color_temp_kelvin, hs_color } : action === 'turn_off' || action === 'toggle' ? {} : params;
        // JSON drops undefined fields, so absent params are simply not sent.
        await callService(c, domain, action, data, { entity_id: id });
      } catch (err) {
        // only roll back if HA has not already delivered newer truth
        if (guess && things.get(id) === guess) { things.set(id, before); emit([before]); }
        throw err;
      }
    },
  };
}
