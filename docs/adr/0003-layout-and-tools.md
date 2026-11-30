# 3. Layout and tools

`schema/`, `bake/` (Python with uv, Blender headless), `engine/` (TypeScript, three.js, camera-controls),
`sources/`, `card/` (Lit, HACS), `app/` (standalone page), `examples/`. Reuse existing libraries; Madori is glue.
CI: lint, types, tests, a headless render diff, HACS validation. Branches: feature → `develop` → `main`.
