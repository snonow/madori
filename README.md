# Madori

間取り, "floor plan": a detailed, fast 3D twin of a home for Home Assistant, built from a YAML description.
Blender bakes the light of each lamp; the browser mixes those light maps live from Home Assistant states.

Early design, nothing to install yet. Decisions: [docs/adr](docs/adr/). MIT licence.

## Build notes

- Bake: needs Blender 4.5, uv, node and **toktx** (KTX-Software release, expected under ~/.local/ktx/usr). Output is KTX2 + Meshopt via gltf-transform, with the light maps (WebP) appended.
- Viewer: `engine/src/viewer.js` (three.js, one module, API in its header). `cd engine && npm ci`, then `cd card && npm ci`:
  `npm run build` gives `card/dist/madori-card.js` (the HACS card, engine included), `npm run build:app` gives the single-file lab page `app/dist/index.html`
  (open it with `?demo` next to `examples/sample-flat.glb`; `?debug` adds the raw light panel, `?view=Bedroom` picks a room).
- Tests (`card/`): `npm test`; `npm run test:e2e` and `npm run test:visual` run headless Chromium on SwiftShader (3 fixed views against `card/test/ref`;
  after a deliberate look change `UPDATE=1 npm run test:visual`). `examples/sample-flat.glb` is the baked demo (rebake: `uv run bake/madori_bake.py examples/sample-flat.yaml out/`).
- Releases: a `v*` tag builds the card and attaches `madori-card.js`, the lab page and the demo glb (`.github/workflows/release.yml`).
