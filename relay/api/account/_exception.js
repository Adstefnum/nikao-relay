import { randomBytes, randomInt } from 'node:crypto';
import { applyEdit, mergeList, SELF_SENTENCE, settle } from '../../../shared/engine.js';
import { account, limited, linked, logSelf, redis, route, saveAccount, sendWhatsApp } from '../_lib.js';
import { cleanDomain, cleanKeyword, isAdmin } from '../_global.js';
import { partnerOf } from './_event.js';
import { notifyPartners } from './_partner.js';

// Exception requests: "allow this site / keyword" with a short reason.
// - With a partner: the partner decides. They get a WhatsApp code (the code adds the
//   entry) and see the request in the partner view (Approve adds it at once).
// - Without a partner: the user approves it by typing SELF_SENTENCE; it waits 24 hours
//   as the policy's pending change (one at a time) and is logged for the admin.
// Nikao's admin sees every request and may still say no (account/admin): a tool, not a gate.
//
// Redis: exreq:<rid> = { id: rid, acct, kind: 'domain'|'keyword', value, reason,
//   status: 'pending-admin'|'denied'|'approved'|'self-pending'|'applied', created, decidedAt?, note?,
//   code?, tries?, codeSentAt?, applyAt? }   (kept 180 days; 'pending-admin' only on old requests)
// exreqs:pending = set of rids waiting for the admin; exreqs:acct:<id> = set of a user's rids.
const TTL = 180 * 86400;
export const reqKey = (rid) => `exreq:${rid}`;
export const loadReq = async (rid) => (typeof rid === 'string' && /^[\w-]{6,40}$/.test(rid) ? JSON.parse((await redis('GET', reqKey(rid))) ?? 'null') : null);
export const saveReq = (r) => redis('SET', reqKey(r.id), JSON.stringify(r), 'EX', TTL);
/** What the user and the admin may see: never the partner's code. */
export const view = ({ code, tries, ...r }) =>
  ({ ...r, ...(r.status === 'self-pending' && r.applyAt <= Date.now() ? { status: 'applied' } : {}), codeSent: !!code });
const withEntry = (policy, r) =>
  r.kind === 'domain' ? { ...policy, allow: mergeList(policy.allow, [r.value]) } : { ...policy, allowKeywords: mergeList(policy.allowKeywords, [r.value]) };

/** The partner said yes (code or partner view): the entry goes on the allow list. */
export async function applyReq(r, a) {
  const policy = settle(a.policy);
  if (policy.lock?.type === 'until' && policy.lock.until > Date.now()) throw Object.assign(new Error('The blocks are locked until a date. Nothing can be loosened before then.'), { status: 400 });
  const next = { ...withEntry(policy, r), updatedAt: Date.now() };
  await saveAccount(r.acct, { ...a, policy: next });
  const done = { ...r, status: 'applied', appliedAt: Date.now(), code: undefined, tries: 0 };
  await saveReq(done);
  return { request: done, policy: next };
}

/** WhatsApps the partner a code for an approved request. Throws a user-facing message. */
export async function sendCode(r, a) {
  const p = await partnerOf(a);
  if (!p) throw Object.assign(new Error('Add an accountability partner first. Your partner gets the code.'), { status: 400 });
  const code = String(randomInt(100000, 1000000));
  await saveReq({ ...r, code, tries: 0, codeSentAt: Date.now() });
  const what = r.kind === 'domain' ? `the site ${r.value}` : `the word "${r.value}"`;
  await sendWhatsApp(
    p.phone,
    `${p.user} asked Nikao to stop blocking ${what}.\n\nIf you agree after talking with them, give them this code: ${code}\nOr approve it in the Nikao app.\nIf not, just ignore this. — Nikao`,
  );
  return { ...r, code };
}

export default route(async ({ id, key, op = 'list', kind, value, reason, reqId, code, sentence }) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account. Link this device again.' }];

  if (op === 'list') {
    const rids = (await redis('SMEMBERS', `exreqs:acct:${id}`)) ?? [];
    const all = (await Promise.all(rids.map(loadReq))).filter(Boolean).sort((x, y) => y.created - x.created);
    const selfLog = ((await redis('LRANGE', `selflog:${id}`, 0, 19)) ?? []).map((x) => JSON.parse(x)).map(({ reasons, at, applyAt }) => ({ reasons, at, applyAt }));
    return [200, { requests: all.map(view), isAdmin: isAdmin(a), hasPartner: linked(a), selfLog, sentence: SELF_SENTENCE }];
  }

  if (op === 'create') {
    const v = kind === 'domain' ? cleanDomain(value) : kind === 'keyword' ? cleanKeyword(value) : '';
    if (!v) return [400, { error: kind === 'domain' ? 'Enter a site like example.com.' : 'Enter a word of 2 to 40 letters.' }];
    const why = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';
    if (why.length < 3) return [400, { error: 'Say in a few words why you need it.' }];
    const partnered = linked(a);
    const ok = typeof sentence === 'string' && sentence.trim().toLowerCase() === SELF_SENTENCE.toLowerCase();
    if (!partnered && !ok) return [400, { error: 'With no partner, type the sentence to approve it yourself.', sentence: SELF_SENTENCE }];
    if (await limited(`rl:exreq:${id}`, 10, 86400)) return [429, { error: 'Too many requests today. Try tomorrow.' }];
    let r = { id: randomBytes(9).toString('base64url'), acct: id, kind, value: v, reason: why, status: 'approved', created: Date.now() };
    let policy;
    if (!partnered) {
      const e = applyEdit(a.policy, withEntry(settle(a.policy), r), Date.now(), { hasPartner: false, self: true });
      if (e.status === 'busy') return [409, { error: 'Another change you approved is still waiting. Try again when it applies, or cancel it on the Lock screen.' }];
      if (e.status === 'rejected') return [400, { error: 'Your blocks are locked until a date. Nothing can be loosened before then.' }];
      policy = e.policy;
      r = { ...r, status: e.status === 'pending' ? 'self-pending' : 'applied', applyAt: policy.pending?.applyAt ?? Date.now() };
      await saveAccount(id, { ...a, policy });
      if (e.status === 'pending') await logSelf(id, a, [`Allow ${kind === 'domain' ? 'the site' : 'the word'} ${v}`], r.applyAt);
    }
    await saveReq(r);
    await redis('SADD', `exreqs:acct:${id}`, r.id);
    await redis('SADD', 'exreqs:pending', r.id); // the admin sees it (and may still say no)
    if (partnered) {
      r = await sendCode(r, a).catch(() => r);
      await notifyPartners(a, `${'Your friend'} asks for an exception`, r.reason).catch(() => {});
    }
    return [200, { request: view(r), ...(policy ? { policy } : {}) }];
  }

  const r = await loadReq(reqId);
  if (!r || r.acct !== id) return [404, { error: 'Request not found.' }];
  if (r.status !== 'approved') return [409, { error: r.status === 'applied' ? 'Already added.' : 'This request is not waiting for your partner.' }];

  if (op === 'ask') {
    if (await limited(`rl:exask:${id}`, 3, 3600)) return [429, { error: 'Too many requests this hour.' }];
    try {
      return [200, { request: view(await sendCode(r, a)) }];
    } catch (e) {
      if (e.status) return [e.status, { error: e.message }];
      throw e;
    }
  }

  if (op === 'apply') {
    if (!r.code) return [400, { error: 'Ask your partner for a code first.' }];
    if (String(code) !== r.code) {
      const tries = (r.tries ?? 0) + 1;
      await saveReq(tries >= 5 ? { ...r, code: undefined, tries: 0 } : { ...r, tries });
      return [400, { error: tries >= 5 ? 'Too many wrong codes. Ask your partner for a new one.' : "That code doesn't match. Ask your partner again." }];
    }
    try {
      const done = await applyReq(r, a);
      return [200, { request: view(done.request), policy: done.policy }];
    } catch (e) {
      if (e.status) return [e.status, { error: e.message }];
      throw e;
    }
  }
  return [400, { error: 'Unknown request.' }];
});
