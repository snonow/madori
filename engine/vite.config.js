import {defineConfig} from 'vite';
import {viteSingleFile} from 'vite-plugin-singlefile';
// one self-contained dist/index.html: the host serves only html and glb
export default defineConfig({plugins: [viteSingleFile()], build: {target: 'es2022', assetsInlineLimit: 1e9}});
