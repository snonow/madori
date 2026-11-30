# madori-card

Lovelace card and standalone page for the Madori 3D home twin. Lit web components, one file build: `npm run build` writes `dist/madori-card.js`.

```yaml
type: custom:madori-card
glb: /local/home.glb
bindings:
  light.example_lamp: light
scenes:
  - {name: Evening, entity: scene.example_evening}
views:                     # optional, merged over the views baked into the GLB
  Living: {position: [0, 5, 7], target: [0, 0, 0]}
```

Standalone: `app/index.html?demo` (mock source) or `?hass=<url>` with a `madori.json` next to it (OAuth, no token stored).
Until `engine/src/viewer.js` lands, `src/stub-viewer.js` stands in for it (same API).
