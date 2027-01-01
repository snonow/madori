import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// ../sources is outside this package: make its bare import resolve to our copy.
export const alias = { 'home-assistant-js-websocket': fileURLToPath(new URL('./node_modules/home-assistant-js-websocket', import.meta.url)) };
// one self-contained file: the Meshopt decoder (wasm) is inlined
export const shared = { resolve: { alias }, server: { fs: { allow: ['..'] } }, esbuild: { legalComments: 'inline' } };
const build = { target: 'es2022', assetsInlineLimit: 1e9 };

export default defineConfig({
  ...shared,
  build: { ...build, lib: { entry: 'src/madori-card.js', formats: ['es'], fileName: () => 'madori-card.js' }, emptyOutDir: true },
});
