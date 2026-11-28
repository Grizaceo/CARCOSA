/* Servidor estático mínimo para probar el build de itch.io sin dependencias.
 *
 * Sirve el juego en 127.0.0.1:<gamePort> y, en localhost:<parentPort>, una
 * página que lo embebe en un <iframe> de OTRO origen — como hace itch.io
 * (la página vive en itch.io y el juego en html-classic.itch.zone).
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm',
  '.zip': 'application/zip', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png',
};

/** genericMime: sirve todo lo que no sea html/js/css como application/octet-stream,
 *  como podría hacerlo un CDN mal configurado (p. ej. .wasm sin application/wasm). */
function serveDir(root, port, host, { genericMime = false } = {}) {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(root, rel === '/' ? 'index.html' : rel);
    if (!file.startsWith(path.resolve(root)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    const ext = path.extname(file);
    const type = genericMime && !['.html', '.js', '.css'].includes(ext)
      ? 'application/octet-stream' : (MIME[ext] || 'application/octet-stream');
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

function serveParent(port, gameUrl, width, height) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>itch.io (simulado)</title></head>
<body style="margin:0;background:#222">
<iframe src="${gameUrl}" width="${width}" height="${height}" style="border:0;display:block"
  allow="autoplay; fullscreen *; gamepad" allowfullscreen></iframe></body></html>`;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, 'localhost', () => resolve(server));
  });
}

module.exports = { serveDir, serveParent };
