'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'public');
const boot = fs.readFileSync(path.join(__dirname, 'real-app-mock-boot.js'));
const port = Number(process.env.PORT || 4174);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(function (req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/real-app-mock-boot.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    res.end(boot);
    return;
  }
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  const abs = path.join(root, file);
  if (!abs.startsWith(root) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  let body = fs.readFileSync(abs);
  if (file === '/index.html') {
    const html = String(body);
    const idx = html.lastIndexOf('</body>');
    body = Buffer.from(html.slice(0, idx) + '<script src="/real-app-mock-boot.js"></script>\n' + html.slice(idx));
  }
  res.writeHead(200, { 'Content-Type': types[path.extname(abs)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(body);
});

server.listen(port, '127.0.0.1', function () {
  console.log('real app harness http://127.0.0.1:' + port + '/');
});
