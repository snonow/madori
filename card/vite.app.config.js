import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { shared } from './vite.config.js';

// the lab page: one app/dist/index.html (glb next to it)
export default defineConfig({
  ...shared,
  root: '../app',
  base: './',
  plugins: [viteSingleFile()],
  build: { target: 'es2022', assetsInlineLimit: 1e9, outDir: 'dist', emptyOutDir: true },
});
