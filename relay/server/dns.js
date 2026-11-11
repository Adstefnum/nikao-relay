import { filterQuery } from '../../shared/dns.js';
import { compiledFor } from './_policy.js';

// DNS-over-HTTPS (RFC 8484) per account: https://<relay>/dns/<id>
// Used by Mac/iPhone profiles, Windows 11 DoH, Chrome/Firefox secure DNS, and
// routers that support DoH. Filters with the account's policy, then forwards to
// the upstream (Cloudflare Family by default).
export default async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const id = url.searchParams.get('id') ?? url.pathname.split('/').pop();
  let q;
  if (req.method === 'GET') {
    const b64 = url.searchParams.get('dns');
    if (!b64) return res.status(400).end();
    q = Buffer.from(b64, 'base64url');
  } else if (req.method === 'POST') {
    if (Buffer.isBuffer(req.body)) q = req.body;
    else {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      q = Buffer.concat(chunks);
    }
  } else return res.status(405).end();
  if (q.length < 17) return res.status(400).end();

  const c = await compiledFor(id, req.headers?.host);
  if (!c) return res.status(404).end();
  try {
    const { answer } = await filterQuery(q, c);
    res.setHeader('Content-Type', 'application/dns-message');
    res.setHeader('Cache-Control', 'max-age=60');
    res.status(200).end(answer);
  } catch (e) {
    console.error(e);
    res.status(502).end();
  }
}
