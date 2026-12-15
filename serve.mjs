// Bilgisayarda deneme: node serve.mjs → http://localhost:5178
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url));
const T = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
http.createServer(async (q, r) => {
  const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  const f = path.join(root, p === '/' ? 'index.html' : p);
  try {
    if (!f.startsWith(root + path.sep)) throw 0;
    const b = await readFile(f);
    r.writeHead(200, { 'Content-Type': (T[path.extname(f)] || 'application/octet-stream') + '; charset=utf-8', 'Cache-Control': 'no-store' }).end(b);
  } catch { r.writeHead(404).end(); }
}).listen(5178, '127.0.0.1', () => console.log('http://localhost:5178'));
