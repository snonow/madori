import { defineConfig } from 'vite';
import { alias } from './vite.config.js';

export default defineConfig({
  root: '../app',
  base: './',
  resolve: { alias },
  server: { fs: { allow: ['..'] } },
  build: { outDir: 'dist', emptyOutDir: true },
});
