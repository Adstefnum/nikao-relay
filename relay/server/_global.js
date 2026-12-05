import { CATALOG, hostOf, kwKey, parseSite, useCatalog } from '../../shared/engine.js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { kv } from './_lib.js';

// Admin: the owner of Nikao, with a password that only they know (ADMIN_PASSWORD; unset = nobody is admin).
// The password gives a token for 12 hours; every admin call carries the token. A new password or a new
// NIKAO_SECRET ends every token.
const HOURS = 12;
const same = (x, y) => timingSafeEqual(createHash('sha256').update(String(x)).digest(), createHash('sha256').update(String(y)).digest());
const sign = (exp) => createHmac('sha256', `${process.env.NIKAO_SECRET}|${process.env.ADMIN_PASSWORD}`).update(`admin|${exp}`).digest('base64url');
const set = () => (process.env.ADMIN_PASSWORD ?? '').length >= 12 && !!process.env.NIKAO_SECRET; // a short password is no password
/** The token for a correct password, or null. */
export function adminToken(password) {
  if (!set() || typeof password !== 'string' || !same(password, process.env.ADMIN_PASSWORD)) return null;
  const exp = Date.now() + HOURS * 3600_000;
  return `${exp}.${sign(exp)}`;
}
export function isAdmin(token) {
  if (!set() || typeof token !== 'string') return false;
  const [exp, mac] = token.split('.');
  return Number(exp) > Date.now() && same(mac, sign(exp));
}

// ---- global lists: admin-approved allows and extra blocks for every user.
// Key "global:lists" = { allow: [domain], allowKeywords: [word], block: [domain|pattern], blockKeywords: [word], blockApps: [app id] }.
export const GLOBAL_KEY = 'global:lists';

/** The host of a site or URL ("https://www.x.com/a" → "x.com"), or '' if there is none. */
export function cleanDomain(v) {
  const s = typeof v === 'string' && v.length <= 200 ? parseSite(hostOf(v)) : null;
  return s?.domain && s.domain.includes('.') ? s.domain : '';
}
/** A keyword: 2-40 letters, digits, spaces, hyphens or apostrophes; '' if not. */
export function cleanKeyword(v) {
  const k = typeof v === 'string' ? kwKey(v).replace(/\s+/g, ' ') : '';
  return /^[\p{L}\p{N}][\p{L}\p{N} '\-]{1,39}$/u.test(k) ? k : '';
}
/** An app id (Android package, bundle id): "com.example.app", lowercase; '' if not. */
export const cleanApp = (v) => (typeof v === 'string' && /^[a-z][\w]*(\.[\w-]+)+$/i.test(v.trim()) && v.length <= 150 ? v.trim().toLowerCase() : '');
const cleanSite = (v) => (typeof v === 'string' && v.length <= 200 && parseSite(v) && parseSite(v).re !== '.*' ? v.trim().toLowerCase() : '');
const uniq = (a, f) => [...new Set((Array.isArray(a) ? a : []).map(f).filter(Boolean))].slice(0, 5000);

export function cleanGlobal(g = {}) {
  return { allow: uniq(g.allow, cleanDomain), allowKeywords: uniq(g.allowKeywords, cleanKeyword), block: uniq(g.block, cleanSite), blockKeywords: uniq(g.blockKeywords, cleanKeyword), blockApps: uniq(g.blockApps, cleanApp) };
}

export async function getGlobal() {
  return cleanGlobal(JSON.parse((await kv('GET', GLOBAL_KEY)) ?? 'null') ?? {});
}

// Blocks are write-only for the admin: added, never shown or removed, so a weak moment can't find one and take it back.
const BLOCKS = ['block', 'blockKeywords', 'blockApps'];
/** What the admin page sees: the allows in full, the blocks only as counts. */
export const adminView = (g) => ({ allow: g.allow, allowKeywords: g.allowKeywords, blocks: Object.fromEntries(BLOCKS.map((k) => [k, g[k].length])) });
/** Saves the admin's changes: a given allow list replaces the old one; block entries are only added. */
export async function saveGlobal(input = {}) {
  const g = await getGlobal();
  const add = (k) => [...g[k], ...(Array.isArray(input[k]) ? input[k] : [])];
  const next = cleanGlobal({ allow: input.allow ?? g.allow, allowKeywords: input.allowKeywords ?? g.allowKeywords, ...Object.fromEntries(BLOCKS.map((k) => [k, add(k)])) });
  await kv('SET', GLOBAL_KEY, JSON.stringify(next));
  dropGlobalCache();
  return next;
}

let cached = { at: 0, g: null };
/** Loads the global lists into this instance's engine (cached 60 s). */
export async function syncGlobal() {
  if (!cached.g || Date.now() - cached.at > 60_000) cached = { at: Date.now(), g: await getGlobal() };
  useCatalog({ GLOBAL: cached.g });
  return CATALOG;
}
export const dropGlobalCache = () => (cached = { at: 0, g: null });
