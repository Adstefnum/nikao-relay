import { createHmac } from 'node:crypto';
import { CATEGORIES, domainIn, kwKey } from '../../../shared/engine.js';
import { account, limited, redis, route } from '../_lib.js';
import { cleanApp, cleanDomain, cleanGlobal, cleanKeyword, dropGlobalCache, getGlobal, GLOBAL_KEY, isAdmin } from '../_global.js';

// Block suggestions: sites, words and apps users add to their own blocks, shared
// without a name so the admin can make them global blocks for everyone.
// - suggest (any account) → { items: [{ type: 'site'|'keyword'|'app', value }] }
// - suggestions | promote | dismiss (admin) → top items; promote = global block list.
//
// Redis: sugg:top = sorted set "type:value" → number of distinct accounts;
// sugg:who:<item> = set of HMAC(item + account id): dedupes, can't be read back to an
// account or linked across items; sugg:first:<item> = first-seen time;
// sugg:hidden = promoted or dismissed items (never counted again).
const TYPES = { site: cleanDomain, keyword: cleanKeyword, app: cleanApp };
const LIST = { site: 'block', keyword: 'blockKeywords', app: 'blockApps' };
const blind = (item, id) => createHmac('sha256', process.env.NIKAO_SECRET ?? '').update(`${item}|${id}`).digest('hex').slice(0, 32);

/** "type:value" for a clean, new item; '' for junk or what every device already blocks. */
function itemOf(x, g, known) {
  const clean = TYPES[x?.type];
  if (!clean || typeof x.value !== 'string') return '';
  // Patterns and pages ("*.x.com/*nsfw*") stay personal: only whole sites and apps are shared.
  if (x.type !== 'keyword' && /[*/?#\s]/.test(x.value.trim().replace(/^https?:\/\//i, '').replace(/\/$/, ''))) return '';
  const v = clean(x.value);
  if (!v) return '';
  if (x.type === 'site' && domainIn(v, [...known.sites, ...g.block])) return '';
  if (x.type === 'keyword' && (known.words.has(v) || g.blockKeywords.includes(v))) return '';
  if (x.type === 'app' && (known.apps.has(v) || g.blockApps.includes(v))) return '';
  return `${x.type}:${v}`;
}
let known;
const builtIn = () =>
  (known ??= {
    sites: Object.values(CATEGORIES).flatMap((c) => c.domains ?? []),
    words: new Set(Object.values(CATEGORIES).flatMap((c) => [...(c.keywords ?? []), ...(c.words ?? [])]).map(kwKey)),
    apps: new Set(Object.values(CATEGORIES).flatMap((c) => c.apps ?? []).map((a) => a.toLowerCase())),
  });

export default route(async ({ id, key, op = 'suggest', items, item }) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account. Link this device again.' }];

  if (op === 'suggest') {
    if (!Array.isArray(items)) return [400, { error: 'No items.' }];
    if (await limited(`sugg:rl:${id}`, 20, 86400)) return [429, { error: 'Too many suggestions today.' }];
    const g = await getGlobal();
    const fresh = [...new Set(items.slice(0, 30).map((x) => itemOf(x, g, builtIn())).filter(Boolean))];
    let added = 0;
    for (const it of fresh) {
      if (await redis('SISMEMBER', 'sugg:hidden', it)) continue;
      if (!(await redis('SADD', `sugg:who:${it}`, blind(it, id)))) continue;
      await redis('SET', `sugg:first:${it}`, String(Date.now()), 'NX');
      await redis('ZINCRBY', 'sugg:top', 1, it);
      added++;
    }
    return [200, { added }];
  }

  if (!isAdmin(a)) return [403, { error: 'Admins only.' }];
  if (op === 'suggestions') {
    const flat = (await redis('ZREVRANGE', 'sugg:top', 0, 99, 'WITHSCORES')) ?? [];
    const out = [];
    for (let i = 0; i < flat.length; i += 2) {
      const [type, ...rest] = flat[i].split(':');
      out.push({ item: flat[i], type, value: rest.join(':'), count: Number(flat[i + 1]), firstSeen: Number(await redis('GET', `sugg:first:${flat[i]}`)) || 0 });
    }
    return [200, { suggestions: out }];
  }
  if (op === 'promote' || op === 'dismiss') {
    const [type, ...rest] = typeof item === 'string' ? item.split(':') : [];
    const value = TYPES[type]?.(rest.join(':'));
    if (!value) return [400, { error: 'Unknown item.' }];
    const it = `${type}:${value}`;
    let global;
    if (op === 'promote') {
      const g = await getGlobal();
      global = cleanGlobal({ ...g, [LIST[type]]: [...g[LIST[type]], value] });
      await redis('SET', GLOBAL_KEY, JSON.stringify(global));
      dropGlobalCache();
    }
    await redis('ZREM', 'sugg:top', it);
    await redis('SADD', 'sugg:hidden', it);
    await redis('DEL', `sugg:who:${it}`);
    return [200, global ? { global } : {}];
  }
  return [400, { error: 'Unknown request.' }];
});
