// Shared by the headless tests: serves app/dist plus the demo glb, opens Chromium on SwiftShader (no GPU needed).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { chromium, webkit } from 'playwright-core';

const root = new URL('../../app/dist/', import.meta.url).pathname;
const glb = new URL('../../examples/sample-flat.glb', import.meta.url).pathname, piece = new URL('../../examples/test-piece.glb', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.glb': 'model/gltf-binary' };

export async function start(engine = chromium) {
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    try {
      const file = p === '/sample-flat.glb' ? glb : p === '/test-piece.glb' ? piece : join(root, normalize(p === '/' ? 'index.html' : p));
      if (!file.startsWith(root) && file !== glb && file !== piece) throw new Error('outside root');
      res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream').end(await readFile(file));
    } catch { res.statusCode = 404; res.end(); }
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const browser = engine === webkit ? await webkit.launch({ executablePath: process.env.WEBKIT_PATH || undefined }) : await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  return { url: `http://127.0.0.1:${server.address().port}/`, browser, close: async () => { await browser.close(); server.close(); } };
}
