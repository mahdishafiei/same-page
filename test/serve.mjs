// Local test server: node test/serve.mjs   then open http://localhost:4173/test/two-ipads.html
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const root = new URL('..', import.meta.url).pathname, types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
createServer(async (q, r) => {
  const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname));
  try {
    const b = await readFile(join(decodeURIComponent(root), p.endsWith('/') ? p + 'index.html' : p));
    r.writeHead(200, { 'content-type': types[extname(p)] || 'text/html', 'cache-control': 'no-store' }).end(b);
  } catch { r.writeHead(404).end('not found'); }
}).listen(4173, 'localhost');
