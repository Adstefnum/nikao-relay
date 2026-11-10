// Compiled policy per account for the DNS endpoints, with subscribed lists merged in.
// Cached per serverless instance; lists are big and change slowly.
import { compile, listUrls, parseBulk, settle } from '../../shared/engine.js';
import { redis } from './_lib.js';
import { syncGlobal } from './_global.js';

const compiled = new Map(); // id → { at, c }
const lists = new Map(); // url → { at, domains }
const POLICY_TTL = 30_000;
const LIST_TTL = 6 * 3600_000;

// Server-side fetches only go to public block-list hosts (no SSRF into the relay's network).
const LIST_HOSTS = ['raw.githubusercontent.com', 'gist.githubusercontent.com', 'codeberg.org', 'gitlab.com', 'v.firebog.net', 'big.oisd.nl', 'small.oisd.nl', 'nsfw.oisd.nl', 'adaway.org', 'pgl.yoyo.org', 'someonewhocares.org', 'cdn.jsdelivr.net'];
export function safeListUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.port && !u.username && (LIST_HOSTS.includes(u.hostname) || u.hostname.endsWith('.github.io'));
  } catch {
    return false;
  }
}

async function listDomains(urls) {
  const out = [];
  for (const url of (urls ?? []).filter(safeListUrl)) {
    let l = lists.get(url);
    if (!l || Date.now() - l.at > LIST_TTL) {
      try {
        const res = await fetch(url, { redirect: 'error' });
        l = { at: Date.now(), domains: res.ok ? parseBulk(await res.text()).sites : l?.domains ?? [] };
      } catch {
        l = { at: Date.now() - LIST_TTL + 60_000, domains: l?.domains ?? [] }; // retry in a minute
      }
      lists.set(url, l);
    }
    out.push(...l.domains);
  }
  return out;
}

export async function compiledFor(id, host) {
  const hit = compiled.get(id);
  if (hit && Date.now() - hit.at < POLICY_TTL) return hit.c;
  const a = JSON.parse((await redis('GET', `acct:${id}`)) ?? 'null');
  if (!a) return null;
  const policy = settle(a.policy);
  await syncGlobal().catch(() => {}); // admin's global allows and blocks
  const c = compile(policy, { listDomains: await listDomains(listUrls(policy)), alwaysAllow: host ? [host] : [] });
  compiled.set(id, { at: Date.now(), c });
  return c;
}
