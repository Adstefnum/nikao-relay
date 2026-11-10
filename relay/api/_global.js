import { CATALOG, hostOf, kwKey, parseSite, useCatalog } from '../../shared/engine.js';
import { redis } from './_lib.js';

// Admin: a Google-signed-in account whose verified email is in ADMIN_EMAILS
// (comma list, e.g. "stephen.adesinajobs@gmail.com"). Unset = nobody is admin.
export function isAdmin(a) {
  const list = (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return !!(a?.google && typeof a.email === 'string' && a.email && list.includes(a.email.toLowerCase()));
}

// ---- global lists: admin-approved allows and extra blocks for every user.
// Redis key "global:lists" = { allow: [domain], allowKeywords: [word], block: [domain|pattern], blockKeywords: [word], blockApps: [app id] }.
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
  return cleanGlobal(JSON.parse((await redis('GET', GLOBAL_KEY)) ?? 'null') ?? {});
}

let cached = { at: 0, g: null };
/** Loads the global lists into this instance's engine (cached 60 s). */
export async function syncGlobal() {
  if (!cached.g || Date.now() - cached.at > 60_000) cached = { at: Date.now(), g: await getGlobal() };
  useCatalog({ GLOBAL: cached.g });
  return CATALOG;
}
export const dropGlobalCache = () => (cached = { at: 0, g: null });
