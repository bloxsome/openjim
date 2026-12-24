import { createReadStream, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { API_PORT, MOBILE_PORT } from './env.ts';

/**
 * Serves the exported web build of the member app. The API allows no
 * cross-origin calls, so it is reached through this same origin.
 */
const root = join(import.meta.dirname, '../../apps/mobile/dist');
const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon', '.png': 'image/png', '.json': 'application/json', '.ttf': 'font/ttf' };

createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  if (pathname.startsWith('/v1/')) {
    const upstream = request({ host: 'localhost', port: API_PORT, path: req.url, method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(upstream);
    return;
  }
  // Every address without a file belongs to the app's own router.
  let file = join(root, normalize(decodeURIComponent(pathname)));
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) file = join(root, 'index.html');
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
}).listen(MOBILE_PORT);
