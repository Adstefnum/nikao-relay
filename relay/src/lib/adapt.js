import { Readable } from 'node:stream';

/**
 * Runs a handler written for Node's (req, res), as the handlers in server/ are, as a Next route handler.
 * The handlers and their tests stay as they were: `req.body` is the parsed JSON (or the handler reads the
 * raw stream itself, as the WhatsApp webhook and DNS do), `req.query` carries the query and the route params.
 */
export const adapt = (handler) => async (request, ctx) => {
  const url = new URL(request.url);
  const raw = Buffer.from(await request.arrayBuffer());
  const req = Object.assign(Readable.from(raw.length ? [raw] : []), {
    method: request.method,
    url: url.pathname + url.search,
    headers: Object.fromEntries(request.headers),
    query: { ...Object.fromEntries(url.searchParams), ...(await ctx?.params) },
  });
  if ((request.headers.get('content-type') ?? '').includes('json')) {
    try { req.body = raw.length ? JSON.parse(raw.toString()) : {}; } catch { req.body = {}; }
  }
  let status = 200, body = null;
  const headers = new Headers();
  const res = {
    get headersSent() { return body !== null; },
    status: (code) => ((status = code), res),
    setHeader: (k, v) => (headers.set(k, String(v)), res),
    json: (obj) => (headers.set('Content-Type', 'application/json'), (body = JSON.stringify(obj)), res),
    end: (data = '') => ((body = data), res),
  };
  await handler(req, res);
  return new Response(status === 204 || status === 304 ? null : body ?? '', { status, headers });
};
