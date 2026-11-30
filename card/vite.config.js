import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// ../sources is outside this package: make its bare import resolve to our copy.
export const alias = { 'home-assistant-js-websocket': fileURLToPath(new URL('./node_modules/home-assistant-js-websocket', import.meta.url)) };

export default defineConfig({
  resolve: { alias },
  server: { fs: { allow: ['..'] } },
  build: {
    lib: { entry: 'src/madori-card.js', formats: ['es'], fileName: () => 'madori-card.js' },
    emptyOutDir: true,
  },
});
