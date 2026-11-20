// Compiled policy per account for the DNS endpoints, with subscribed lists merged in.
// Cached per serverless instance; lists are big and change slowly.
import { compile, listUrls, parseBulk, settle } from '../../shared/engine.js';
import { kv } from './_lib.js';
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

// The domains of each subscribed list, fetched again after LIST_TTL. A failed fetch keeps the same array.
async function listArrays(urls) {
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
    out.push(l.domains);
  }
  return out;
}

// Every POLICY_TTL the inputs are read again, but compile() (the costly part) runs only when one changed.
export async function compiledFor(id, host) {
  const hit = compiled.get(id);
  if (hit && Date.now() - hit.at < POLICY_TTL) return hit.c;
  const raw = await kv('GET', `acct:${id}`);
  const a = JSON.parse(raw ?? 'null');
  if (!a) return null;
  const policy = settle(a.policy);
  const g = await syncGlobal().then((cat) => JSON.stringify(cat.GLOBAL)).catch(() => ''); // admin's global allows and blocks
  const arrays = await listArrays(listUrls(policy));
  const key = `${raw}\n${g}\n${host ?? ''}`;
  if (hit && hit.key === key && hit.arrays.length === arrays.length && hit.arrays.every((d, i) => d === arrays[i])) {
    hit.at = Date.now();
    return hit.c;
  }
  const c = compile(policy, { listDomains: arrays.flat(), alwaysAllow: host ? [host] : [] });
  compiled.set(id, { at: Date.now(), key, arrays, c });
  return c;
}
