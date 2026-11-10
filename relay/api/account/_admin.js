import { account, readList, redis, route } from '../_lib.js';
import { cleanGlobal, dropGlobalCache, getGlobal, GLOBAL_KEY, isAdmin } from '../_global.js';
import { loadReq, saveReq, sendCode, view } from './_exception.js';

// Admin panel API (Nikao's own admin only, checked on every call):
// list   → open exception requests (with who asked), the global lists and recent
//          self-approved loosenings (users with no partner)
// decide → { reqId, approve, note }: a request now goes straight to the partner (or
//          waits 24 h when self-approved); the admin may still say no before it applies.
//          Old 'pending-admin' requests: approve sends the partner a WhatsApp code.
// global → { global: { allow, allowKeywords, block, blockKeywords } } replaces the global lists
export default route(async ({ id, key, op = 'list', reqId, approve, note, global }) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account. Link this device again.' }];
  if (!isAdmin(a)) return [403, { error: 'Admins only.' }];

  if (op === 'list') {
    const rids = (await redis('SMEMBERS', 'exreqs:pending')) ?? [];
    const reqs = (await Promise.all(rids.map(loadReq))).filter((r) => r && ['pending-admin', 'approved'].includes(r.status)).sort((x, y) => x.created - y.created);
    const who = async (acct) => {
      const u = JSON.parse((await redis('GET', `acct:${acct}`)) ?? 'null');
      return { name: '', email: u?.email ?? '', hasPartner: !!u?.partner };
    };
    return [200, { requests: await Promise.all(reqs.map(async (r) => ({ ...view(r), user: await who(r.acct) }))), global: await getGlobal(), selfLog: await readList('selflog:all', 50) }];
  }

  if (op === 'decide') {
    const r = await loadReq(reqId);
    if (!r) return [404, { error: 'Request not found.' }];
    await redis('SREM', 'exreqs:pending', r.id);
    if (r.status === 'approved' && !approve) {
      const denied = { ...r, status: 'denied', decidedAt: Date.now(), code: undefined, note: typeof note === 'string' ? note.trim().slice(0, 300) : '' };
      await saveReq(denied);
      return [200, { request: view(denied), partner: 'not-sent' }];
    }
    if (r.status !== 'pending-admin') return [409, { error: 'Already decided.' }];
    const decided = { ...r, status: approve ? 'approved' : 'denied', decidedAt: Date.now(), note: typeof note === 'string' ? note.trim().slice(0, 300) : '' };
    await saveReq(decided);
    let partner = 'not-sent';
    if (approve) {
      const owner = JSON.parse((await redis('GET', `acct:${r.acct}`)) ?? 'null');
      // The partner gets the code now; without a partner the user is told to add one, then asks again.
      if (owner) await sendCode(decided, owner).then(() => (partner = 'sent'), () => {});
    }
    return [200, { request: view(decided), partner }];
  }

  if (op === 'global') {
    const g = cleanGlobal(global ?? {});
    await redis('SET', GLOBAL_KEY, JSON.stringify(g));
    dropGlobalCache();
    return [200, { global: g }];
  }
  return [400, { error: 'Unknown request.' }];
});
