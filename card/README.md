# madori-card

Lovelace card and standalone page for the Madori 3D home twin. Lit web components, one file build: `npm run build` writes `dist/madori-card.js`.

```yaml
type: custom:madori-card
glb: /local/home.glb
bindings:
  light.example_lamp: light
scenes:                    # after the built-in "All off"; a HA scene, or the lights it sets
  - {name: Evening, entity: scene.example_evening}
  - {name: Cinema, lights: {light.example_lamp: {brightness_pct: 15, color_temp_kelvin: 2200}}}
views:                     # optional, merged over the views baked into the GLB
  Living: {position: [0, 5, 7], target: [0, 0, 0]}
```

Standalone: `app/index.html?demo` (mock source) or `?hass=<url>` with a `madori.json` next to it (Home Assistant login; the tokens stay in memory, or in `localStorage` when `madori.json` itself names the Home Assistant:
[security-review.md](../docs/security-review.md#token-handling)).
Rooms come from the glb (the yaml's `rooms`): tap one to drive all its lights; tap a lamp dot for one lamp. See [docs/card.md](../docs/card.md).

## Exterior, intro and quality (optional)

```yaml
exterior:                  # engine/src/viewer.js: the surroundings, from exterior/ (an exterior.glb in metres, north = -Z)
  glb: /local/exterior.glb
  offset: [-600, -8270]    # cm, where the exterior's origin is in the flat (x right, y forward)
  floor: 12                # m, the flat's floor above the street
  rotation: 0              # deg clockwise from north of the flat's +y
  lat: 45.7578             # the sun: exterior/sun.js gives its direction from the date and time; it lights the exterior (one shadow map)
  lon: 4.832               #   and scales the baked daylight map and the sky
  window: [200, 0, 155]    # cm, optional: the intro flies through it
  attribution: "© OpenStreetMap contributors · IGN data, Licence Ouverte Etalab 2.0"   # shown while the exterior is on screen
intro: true                # opt-in: street -> overview first; any input skips it, reduced motion jumps
poster: /local/poster.jpg  # optional: shown blurred until the first frame
```

The exterior loads after the first frame and is skipped (the flat shows alone) if the file is missing. Quality steps down by itself
(post-processing, then pixel ratio) when the frame rate stays under 30 fps for 2 s; `quality: {adaptive: false}` stops that.
Lab page: `?time=2026-06-21T14:00:00Z` fixes the sun, `?noext`, `?intro`, `?place` (tap your unit on the block: docs/exterior.md).
