// Minimal Home Assistant websocket server: auth, subscribe_entities, call_service.
// Enough protocol for home-assistant-js-websocket; not a re-implementation of HA.
import { WebSocketServer } from 'ws';

export const TOKEN = 'test-token';

export async function startFakeHA(initial) {
  const states = structuredClone(initial); // id -> {s, a}
  const subs = new Set(); // [socket, subscription id]
  const push = (id) => {
    for (const [ws, sid] of subs) ws.send(JSON.stringify({ id: sid, type: 'event', event: { c: { [id]: { '+': { s: states[id].s, a: states[id].a, lc: Date.now() / 1000 } } } } }));
  };
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  wss.on('connection', (ws) => {
    const send = (m) => ws.send(JSON.stringify(m));
    send({ type: 'auth_required', ha_version: '2026.1.0' });
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.type === 'auth') return send(m.access_token === TOKEN ? { type: 'auth_ok', ha_version: '2026.1.0' } : { type: 'auth_invalid', message: 'bad token' });
      if (m.type === 'ping') return send({ id: m.id, type: 'pong' });
      if (m.type === 'subscribe_entities') {
        subs.add([ws, m.id]);
        send({ id: m.id, type: 'result', success: true, result: null });
        const a = Object.fromEntries(Object.entries(states).map(([id, v]) => [id, { s: v.s, a: v.a, c: 'ctx', lc: 0 }]));
        return send({ id: m.id, type: 'event', event: { a } });
      }
      if (m.type === 'call_service') {
        const { service, service_data: d = {}, target } = m;
        const id = target?.entity_id;
        if (d.brightness_pct > 100) return send({ id: m.id, type: 'result', success: false, error: { code: 'invalid_format', message: 'brightness_pct out of range' } });
        const st = states[id];
        if (service === 'turn_on') { st.s = 'on'; if (d.brightness_pct != null) st.a.brightness = Math.round(d.brightness_pct * 2.55); }
        else st.s = service === 'toggle' ? (st.s === 'on' ? 'off' : 'on') : 'off';
        send({ id: m.id, type: 'result', success: true, result: { context: {} } });
        return push(id);
      }
      send({ id: m.id, type: 'result', success: true, result: null }); // supported_features etc.
    });
    ws.on('close', () => { for (const s of subs) if (s[0] === ws) subs.delete(s); });
  });
  return {
    url: `http://127.0.0.1:${wss.address().port}`,
    /** Change state from outside the client under test. */
    external: async (id, state) => { states[id].s = state; push(id); },
    close: () => { wss.clients.forEach((c) => c.terminate()); wss.close(); },
  };
}
