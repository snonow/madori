import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { cpSync } from 'node:fs';
import { shared } from './vite.config.js';

// the lab page: one app/dist/index.html (glb next to it), and draco/, the decoder a piece's model may need (fetched only then)
const draco = '../engine/node_modules/three/examples/jsm/libs/draco/gltf/';
export default defineConfig({
  ...shared,
  root: '../app',
  base: './',
  plugins: [viteSingleFile(), { name: 'draco', closeBundle() { for (const f of ['draco_wasm_wrapper.js', 'draco_decoder.wasm']) cpSync(draco + f, `../app/dist/draco/${f}`); } }],
  build: { target: 'es2022', assetsInlineLimit: 1e9, outDir: 'dist', emptyOutDir: true },
});
