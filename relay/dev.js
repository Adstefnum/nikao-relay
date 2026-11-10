// Local stand-in for Vercel: serves api/**.js on :3000 with Vercel's req.body / res.status().json().
// Usage: npm run dev (loads .env.local). Not deployed.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';

process.loadEnvFile?.(new URL('.env.local', import.meta.url).pathname);
const PORT = Number(process.env.PORT ?? 3000);
const RAW_BODY = new Set(['/api/whatsapp', '/api/dns']); // read their own stream (HMAC check / binary DNS)

createServer(async (req, res) => {
  let path = new URL(req.url, 'http://x').pathname.replace(/\/$/, '');
  // vercel.json rewrite: /dns/<id> → /api/dns?id=<id>
  if (path.startsWith('/dns/')) path = '/api/dns';
  // Dynamic route: /api/account/<action> → api/account/[action].js
  const action = path.match(/^\/api\/account\/(\w+)$/)?.[1];
  if (action) (req.query = { action }), (path = '/api/account/[action]');
  if (!path.startsWith('/api/')) return serveStatic(path, res);
  const file = new URL(`.${path}.js`, import.meta.url);
  if (!path.startsWith('/api/') || path.includes('/_') || !existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  if (!RAW_BODY.has(path) && req.method === 'POST') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    try { req.body = raw ? JSON.parse(raw) : {}; } catch { req.body = {}; }
  }
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (obj) => (res.setHeader('Content-Type', 'application/json'), res.end(JSON.stringify(obj)));
  const { default: handler } = await import(file.href);
  try {
    await handler(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.status(500).json({ error: 'dev server error' });
  }
  console.log(req.method, path, res.statusCode);
}).listen(PORT, () => console.log(`nikao relay (local) on http://localhost:${PORT}`));

// Static files as Vercel serves them, with vercel.json's redirect (/ → /app) and the
// hosted web app's fallback (/app/* → /app/index.html, npm run build:web).
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.mp4': 'video/mp4' };
function serveStatic(path, res) {
  if (path === '') return res.writeHead(307, { Location: '/app' }).end();
  // Only what Vercel serves as pages and media (not dev.js, qr.js, tests, .env files).
  const isFile = (p) => /^\/(app\/|media\/|[\w-]+\.html$)/.test(p) && !p.split('/').some((s) => s.startsWith('.') && s !== '.') && existsSync(new URL(`.${p}`, import.meta.url)) && statSync(new URL(`.${p}`, import.meta.url)).isFile();
  let p = decodeURIComponent(path);
  if (!isFile(p) && (p === '/app' || p.startsWith('/app/'))) p = '/app/index.html';
  if (!isFile(p)) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(readFileSync(new URL(`.${p}`, import.meta.url)));
}
