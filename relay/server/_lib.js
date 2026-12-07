import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// Shared helpers (underscore = not a route). The database is MongoDB (_db.js); OpenWA is REST via fetch.
import { kv } from './_db.js';
export { kv };

/** true if `key` has been hit more than `max` times in the last `windowSec`. */
export async function limited(key, max, windowSec) {
  const n = await kv('INCR', key);
  if (n === 1) await kv('EXPIRE', key, windowSec);
  return n > max;
}

// OPENWA_SESSION is the session's name (default "nikao") or its UUID. A name is looked up once and the
// session made if the OpenWA server has none yet, so only OPENWA_BASE_URL and OPENWA_API_KEY need setting.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let sessionId = null;
async function waFetch(path, init = {}) {
  const { OPENWA_BASE_URL, OPENWA_API_KEY } = process.env;
  if (!OPENWA_BASE_URL) throw Object.assign(new Error('openwa not configured'), { status: 503 });
  return fetch(`${OPENWA_BASE_URL}/api${path}`, { ...init, headers: { 'Content-Type': 'application/json', 'X-API-Key': OPENWA_API_KEY }, signal: AbortSignal.timeout(init.method === 'POST' ? 90_000 : 8000) });
}
async function session() {
  const name = process.env.OPENWA_SESSION || 'nikao';
  if (UUID.test(name)) return name;
  if (sessionId) return sessionId;
  const res = await waFetch('/sessions');
  if (!res.ok) throw new Error(`openwa ${res.status}: ${await res.text()}`);
  const list = await res.json();
  const found = (Array.isArray(list) ? list : list.data ?? []).find((s) => s.name === name);
  if (found) return (sessionId = found.id);
  const made = await waFetch('/sessions', { method: 'POST', body: JSON.stringify({ name }) });
  if (!made.ok) throw new Error(`openwa ${made.status}: ${await made.text()}`);
  return (sessionId = (await made.json()).id);
}

export async function sendWhatsApp(phone, text) {
  const res = await waFetch(`/sessions/${await session()}/messages/send-text`, { method: 'POST', body: JSON.stringify({ chatId: `${phone.replace(/\D/g, '')}@c.us`, text }) });
  if (!res.ok) throw new Error(`openwa ${res.status}: ${await res.text()}`);
}

/** The OpenWA session that sends Nikao's messages: its state ('' ), its QR ('/qr'), start and stop. */
export async function openwa(path = '', method = 'GET') {
  const res = await waFetch(`/sessions/${await session()}${path}`, { method });
  if (res.status === 404) sessionId = null; // deleted on the OpenWA side: look it up (or make it) again next time
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
}

export const validPhone = (p) => typeof p === 'string' && /^\+\d{8,15}$/.test(p);
// Names go into messages sent from the Nikao number: letters only, so no links or lures.
export const cleanName = (n) =>
  typeof n === 'string' && /^[\p{L}][\p{L} '\-]{0,29}$/u.test(n.trim()) ? n.trim() : '';
export const clientIp = (req) => String(req.headers?.['x-forwarded-for'] ?? 'unknown').split(',')[0].trim();

/** POST-only JSON handler with uniform errors. */
export const route = (fn) => async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const [status, body] = await fn(req.body ?? {}, req);
    res.status(status).json(body);
  } catch (e) {
    console.error(e);
    if (e.status === 503) return res.status(503).json({ error: "WhatsApp messages aren't set up yet. Skip this for now and add your partner later." });
    res.status(502).json({ error: "Couldn't send right now. Try again in a minute." });
  }
};

// ---- blocking accounts: one per user, shared by all their devices.
export const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex');

/** Loads an account after checking its key; null if missing or wrong. */
export async function account(id, key) {
  if (typeof id !== 'string' || typeof key !== 'string') return null;
  const a = JSON.parse((await kv('GET', `acct:${id}`)) ?? 'null');
  return a && a.keyHash === hashKey(key) ? a : null;
}
export const saveAccount = (id, a) => kv('SET', `acct:${id}`, JSON.stringify(a));

// ---- sign in with Google: one Google user = one account, on every device.
/** The verified Google user behind an ID token from our own OAuth clients, or null. */
export async function googleUser(idToken) {
  if (typeof idToken !== 'string' || idToken.length > 4096) return null;
  const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
  if (!res.ok) return null;
  const t = await res.json();
  const ours = (process.env.GOOGLE_CLIENT_IDS ?? '').split(',').filter(Boolean);
  const fresh = Number(t.exp) * 1000 > Date.now();
  const issuer = t.iss === 'accounts.google.com' || t.iss === 'https://accounts.google.com';
  return ours.includes(t.aud) && issuer && fresh && t.sub ? { sub: t.sub, email: t.email ?? '', verified: t.email_verified === true || t.email_verified === 'true' } : null;
}

// Account keys behind a Google login are kept encrypted (AES-256-GCM, NIKAO_SECRET).
const box = () => createHash('sha256').update(process.env.NIKAO_SECRET ?? '').digest();
export function seal(text) {
  if (!process.env.NIKAO_SECRET) throw new Error('NIKAO_SECRET is not set');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', box(), iv);
  const out = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), out].map((b) => b.toString('base64url')).join('.');
}
export function open(sealed) {
  const [iv, tag, out] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', box(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(out), d.final()]).toString('utf8');
}

/** The relay's public origin (invite links, alarm callbacks). */
export const baseUrl = (req) => process.env.RELAY_URL || (req?.headers?.host ? `https://${req.headers.host}` : 'https://nikao-relay.vercel.app');

/** A partner is linked: on WhatsApp (code opt-in) or in the app (invite). */
export const linked = (a) => !!a?.partner || !!a?.partners?.length;

/**
 * A loosening the user approved alone (no partner): kept for their history and for
 * the admin. Only the change list, never a site the user visited.
 */
export async function logSelf(id, a, reasons, applyAt) {
  const e = JSON.stringify({ acct: id, email: a.email ?? '', name: '', reasons, at: Date.now(), applyAt });
  await kv('LPUSH', `selflog:${id}`, e);
  await kv('LTRIM', `selflog:${id}`, 0, 49);
  await kv('LPUSH', 'selflog:all', e);
  await kv('LTRIM', 'selflog:all', 0, 199);
}
export const readList = async (key, n = 20) => ((await kv('LRANGE', key, 0, n - 1)) ?? []).map((x) => JSON.parse(x));
