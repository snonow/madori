# Madori

間取り, "floor plan": a detailed, fast 3D twin of a home for Home Assistant, built from a YAML description.
Blender bakes the light of each lamp; the browser mixes those light maps live from Home Assistant states.

Early design, nothing to install yet. Decisions: [docs/adr](docs/adr/). MIT licence.

## Build notes

- Bake: needs Blender 4.5, uv, node and **toktx** (KTX-Software release, expected under ~/.local/ktx/usr). Output is KTX2 + Meshopt via gltf-transform, with the light maps (WebP) appended.
- Viewer: `cd engine && npm ci && npm run build` gives one self-contained dist/index.html (no CDN, transcoder inlined). API for UI layers: engine/src/viewer.js.
