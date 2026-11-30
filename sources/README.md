# Madori sources

A source tells the engine what things are doing, and carries commands back. Plain ESM, JSDoc types, no build.

```js
source.subscribe((things) => {})   // things: [{id, state, attributes}], changed ones only; returns unsubscribe
source.act(id, 'turn_on', {brightness_pct: 40, color_temp_kelvin: 2700})  // turn_on | turn_off | toggle
```

- `core.js`: `effectFor(thing, {effect, params})` is pure and returns render params for `light`, `glow`, `tint`,
  `label` or `presence`. `createRegistry(sources, bindings)` applies a `{thingId: binding}` table to one or more sources.
- `mock.js`: in-memory source (`light.example_*`) for tests and the demo.
- `ha.js`: Home Assistant, via `home-assistant-js-websocket`. `haSource({connection})` inside a Lovelace card,
  `haSource({auth})` or `haSource({hassUrl})` (OAuth) on a standalone page. Calls are optimistic and roll back on failure.

Add a source (presence sensor, Frigate, MQTT): export an object with `subscribe` and `act` that emits the same
`{id, state, attributes}` shape. Pick the ids and effects in the binding table; the engine does not change.

Tests: `npm ci && npm test`. They use a fake HA websocket server; set `MADORI_HA_URL` and `MADORI_HA_TOKEN` to run
the same tests against a real Home Assistant with the `demo` integration.
