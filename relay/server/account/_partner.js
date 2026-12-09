import { randomBytes } from 'node:crypto';
import { mergeList, settle } from '../../../shared/engine.js';
import { account, baseUrl, limited, readList, kv, route, saveAccount, sendWhatsApp } from '../_lib.js';
import { cleanDomain, cleanKeyword } from '../_global.js';
import { partnerOf, validDay, weekOf } from './_event.js';
import { applyReq, loadReq, saveReq } from './_exception.js';

// The partner in the app. The user invites the partner they already linked on WhatsApp:
// the relay WhatsApps that number a one-time link, so the user can't link a second
// account of their own to approve their own changes. The partner opens it (web or app),
// signs in with Google and is linked. Partners are a list (one for now).
//
// Keys: invite:<token> = { acct } (7 days, one use); push:<acct> = Expo push tokens;
// alerts:<id> = recent alerts (rule names only); alarm:<id> = the call alarm (a try, at most once per 3 h)
// { nonce, at, n, sent, acked? } (1 h); unlocks:<id> = open loosening requests.
export const MAX_PARTNERS = 1;
export const ALARM = { everySec: 60, max: 10 };
const PUSH_TOKEN = /^Expo(nent)?PushToken\[[\w-]{10,200}\]$/;

/** One line in the partner's "recent alerts": a rule name or fixed text, never a site. */
export async function logAlert(id, kind, text) {
  await kv('LPUSH', `alerts:${id}`, JSON.stringify({ kind, text, at: Date.now() }));
  await kv('LTRIM', `alerts:${id}`, 0, 29);
  await kv('EXPIRE', `alerts:${id}`, 30 * 86400);
}

async function pushTokens(a) {
  const lists = await Promise.all((a.partners ?? []).map((p) => kv('SMEMBERS', `push:${p.acct}`)));
  return [...new Set(lists.flat().filter(Boolean))];
}

/** Expo push to every partner device (needs FCM / APNs credentials in EAS). */
export async function push(a, message) {
  const to = await pushTokens(a);
  if (!to.length) return 0;
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (process.env.EXPO_ACCESS_TOKEN) headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  await fetch('https://exp.host/--/api/v2/push/send', { method: 'POST', headers, body: JSON.stringify(to.map((t) => ({ to: t, ...message }))) });
  return to.length;
}
export const notifyPartners = (a, title, body) => push(a, { title, body, sound: 'default', priority: 'high', data: { kind: 'request' } });

const alarmPush = (id, a, n) => {
  const name = 'Your friend';
  return push(a, {
    title: `Call ${name} now`,
    body: `${name} has hit their Nikao blocks ${n} times today. Tap "I'm calling now", then call.`,
    sound: 'alarm.wav',
    channelId: 'alarm',
    categoryId: 'alarm',
    priority: 'high',
    ttl: ALARM.everySec,
    data: { kind: 'alarm', user: id },
  });
};

/** Asks QStash to call /api/account/alarm in 60 s (no QSTASH_TOKEN: one push only). */
async function scheduleRepeat(base, id, nonce) {
  if (!process.env.QSTASH_TOKEN) return false;
  const q = process.env.QSTASH_URL || 'https://qstash.upstash.io';
  const res = await fetch(`${q}/v2/publish/${base}/api/account/alarm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.QSTASH_TOKEN}`, 'Content-Type': 'application/json', 'Upstash-Delay': `${ALARM.everySec}s` },
    body: JSON.stringify({ user: id, nonce }),
  });
  return res.ok;
}

/** The call alarm (a try, at most once per 3 h): loud pushes to the partner's devices every 60 s, up to 10, until "I'm calling now". */
export async function ringAlarm(id, a, n, base) {
  if (!a.partners?.length) return;
  const nonce = randomBytes(12).toString('base64url');
  await kv('SET', `alarm:${id}`, JSON.stringify({ nonce, at: Date.now(), n, sent: 1 }), 'EX', 3600);
  await alarmPush(id, a, n).catch(() => {});
  await scheduleRepeat(base, id, nonce).catch(() => {});
}

/** QStash callback (/api/account/alarm): one more push, unless acknowledged or done. */
export const repeatAlarm = route(async ({ user, nonce }, req) => {
  const s = typeof user === 'string' ? JSON.parse((await kv('GET', `alarm:${user}`)) ?? 'null') : null;
  if (!s || s.nonce !== nonce || s.acked || s.sent >= ALARM.max) return [200, { done: true }];
  const a = JSON.parse((await kv('GET', `acct:${user}`)) ?? 'null');
  if (!a) return [200, { done: true }];
  await kv('SET', `alarm:${user}`, JSON.stringify({ ...s, sent: s.sent + 1 }), 'EX', 3600);
  await alarmPush(user, a, s.n).catch(() => {});
  if (s.sent + 1 < ALARM.max) await scheduleRepeat(baseUrl(req), user, nonce).catch(() => {});
  return [200, { sent: s.sent + 1 }];
});

const sumWeek = async (id) => {
  const flat = (await kv('HGETALL', `tries:${id}:${weekOf()}`)) ?? [];
  let n = 0;
  for (let i = 0; i < flat.length; i += 2) if (flat[i] !== 'Tried to get around Nikao') n += Number(flat[i + 1]);
  return n;
};

/** Everything the partner view shows for one person. */
async function person(uid, u, day) {
  const unlocks = [];
  for (const nonce of (await kv('SMEMBERS', `unlocks:${uid}`)) ?? []) {
    const x = JSON.parse((await kv('GET', `unlock:${nonce}`)) ?? 'null');
    if (!x) await kv('SREM', `unlocks:${uid}`, nonce);
    else if (!x.approved) unlocks.push({ kind: 'unlock', ref: nonce, items: x.reasons, at: x.at ?? 0 });
  }
  const reqs = (await Promise.all(((await kv('SMEMBERS', `exreqs:acct:${uid}`)) ?? []).map(loadReq))).filter((r) => r?.status === 'approved');
  const exceptions = reqs.map((r) => ({ kind: 'exception', ref: r.id, items: [r.kind === 'domain' ? `Allow the site ${r.value}` : `Allow the word "${r.value}"`], reason: r.reason, at: r.created }));
  const alarm = JSON.parse((await kv('GET', `alarm:${uid}`)) ?? 'null');
  return {
    id: uid,
    name: 'Your friend',
    phone: u.settings?.phone || '',
    today: Number(await kv('GET', `tday:${uid}:${day}`)) || 0,
    week: await sumWeek(uid),
    alerts: await readList(`alerts:${uid}`, 20),
    pending: [...unlocks, ...exceptions].sort((x, y) => y.at - x.at),
    alarm: alarm && !alarm.acked ? { at: alarm.at, n: alarm.n } : null,
  };
}

export default route(async ({ id, key, op, invite, user, kind, ref, approve, value, pushToken, remove, day }, req) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account. Link this device again.' }];

  // ---- the user's side
  if (op === 'invite') {
    if ((a.partners ?? []).length >= MAX_PARTNERS) return [409, { error: 'Your partner is already linked in the app.' }];
    const p = await partnerOf(a);
    if (!p) return [400, { error: 'Add your accountability partner on WhatsApp first. The invite goes to that number.' }];
    if (await limited(`rl:invite:${id}`, 5, 86400)) return [429, { error: 'Too many invites today. Try tomorrow.' }];
    const token = randomBytes(18).toString('base64url');
    await kv('SET', `invite:${token}`, JSON.stringify({ acct: id }), 'EX', 7 * 86400);
    const url = `nikao://partner?invite=${token}`; // opens the Android app; there is no web page for partners
    await sendWhatsApp(p.phone, `${p.user} invites you to the Nikao partner view: see their check-ins, approve changes and get an alarm when they need a call.\n\nOpen this link on the phone that has the Nikao app, and sign in with Google: ${url}\n\nThe link works once, for 7 days. — Nikao`);
    return [200, { sent: true }];
  }

  // ---- any signed-in account: this device's push token (used when it is a partner)
  if (op === 'push') {
    if (typeof pushToken !== 'string' || !PUSH_TOKEN.test(pushToken)) return [400, { error: 'Bad push token.' }];
    if (remove) await kv('SREM', `push:${id}`, pushToken);
    else if (((await kv('SMEMBERS', `push:${id}`)) ?? []).length < 10) await kv('SADD', `push:${id}`, pushToken);
    return [200, { ok: true }];
  }

  // ---- the partner's side
  if (op === 'accept') {
    if (!a.google) return [403, { error: 'Sign in with Google first.' }];
    if (await limited(`rl:accept:${id}`, 10, 3600)) return [429, { error: 'Too many tries. Try later.' }];
    const inv = typeof invite === 'string' && /^[\w-]{20,40}$/.test(invite) ? JSON.parse((await kv('GET', `invite:${invite}`)) ?? 'null') : null;
    if (!inv) return [400, { error: 'This invite has expired or was used. Ask for a new one.' }];
    if (inv.acct === id) return [400, { error: "You can't be your own partner. Send the link to your partner." }];
    const u = JSON.parse((await kv('GET', `acct:${inv.acct}`)) ?? 'null');
    if (!u) return [400, { error: 'This invite has expired or was used. Ask for a new one.' }];
    const partners = u.partners ?? [];
    if (!partners.some((p) => p.acct === id) && partners.length >= MAX_PARTNERS) return [409, { error: 'They already have a partner in the app.' }];
    await kv('DEL', `invite:${invite}`);
    await saveAccount(inv.acct, { ...u, partners: partners.some((p) => p.acct === id) ? partners : [...partners, { acct: id, email: a.email ?? '', at: Date.now() }] });
    await saveAccount(id, { ...a, watching: mergeList(a.watching, [inv.acct]) });
    return [200, { user: { id: inv.acct, name: 'Your friend' } }];
  }

  // Every call below is about one person this account is the partner of (checked both ways).
  const mine = async (uid) => {
    if (typeof uid !== 'string' || !(a.watching ?? []).includes(uid)) return null;
    const u = JSON.parse((await kv('GET', `acct:${uid}`)) ?? 'null');
    return u && (u.partners ?? []).some((p) => p.acct === id) ? u : null;
  };

  if (op === 'home') {
    const d = validDay(day) ?? new Date().toISOString().slice(0, 10);
    const people = [];
    for (const uid of a.watching ?? []) {
      const u = await mine(uid);
      if (u) people.push(await person(uid, u, d));
    }
    return [200, { people }];
  }

  const u = await mine(user);
  if (!u) return [404, { error: 'You are not their partner.' }];
  const name = 'Your friend';

  if (op === 'ack') {
    const s = JSON.parse((await kv('GET', `alarm:${user}`)) ?? 'null');
    if (s && !s.acked) await kv('SET', `alarm:${user}`, JSON.stringify({ ...s, acked: Date.now() }), 'EX', 3600);
    await logAlert(user, 'call', 'Your partner is calling');
    return [200, { ok: true }];
  }

  if (op === 'decide') {
    if (kind === 'unlock') {
      const x = typeof ref === 'string' ? JSON.parse((await kv('GET', `unlock:${ref}`)) ?? 'null') : null;
      if (!x || x.id !== user) return [404, { error: 'This request has expired.' }];
      if (approve) await kv('SET', `unlock:${ref}`, JSON.stringify({ ...x, approved: Date.now() }), 'EX', 3600);
      else {
        await kv('DEL', `unlock:${ref}`);
        await kv('SET', `unlock:no:${ref}`, '1', 'EX', 3600);
      }
      await kv('SREM', `unlocks:${user}`, ref);
      return [200, { ok: true }];
    }
    if (kind === 'exception') {
      const r = await loadReq(ref);
      if (!r || r.acct !== user || r.status !== 'approved') return [404, { error: 'This request is no longer open.' }];
      if (!approve) {
        await saveReq({ ...r, status: 'denied', decidedAt: Date.now(), note: 'Your partner said no.', code: undefined });
        return [200, { ok: true }];
      }
      try {
        await applyReq(r, u);
      } catch (e) {
        if (e.status) return [e.status, { error: e.message }];
        throw e;
      }
      return [200, { ok: true }];
    }
    return [400, { error: 'Unknown request.' }];
  }

  // The partner gives access without a request: a site or a word on the allow list.
  if (op === 'allow') {
    const v = kind === 'domain' ? cleanDomain(value) : kind === 'keyword' ? cleanKeyword(value) : '';
    if (!v) return [400, { error: kind === 'domain' ? 'Enter a site like example.com.' : 'Enter a word of 2 to 40 letters.' }];
    const policy = settle(u.policy);
    if (policy.lock?.type === 'until' && policy.lock.until > Date.now()) return [400, { error: `${name}'s blocks are locked until a date.` }];
    const next = kind === 'domain' ? { ...policy, allow: mergeList(policy.allow, [v]) } : { ...policy, allowKeywords: mergeList(policy.allowKeywords, [v]) };
    await saveAccount(user, { ...u, policy: { ...next, updatedAt: Date.now() } });
    await logAlert(user, 'allow', kind === 'domain' ? 'You gave access to a site' : 'You gave access to a word');
    return [200, { ok: true, value: v }];
  }
  return [400, { error: 'Unknown request.' }];
});
