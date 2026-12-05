import { clientIp, limited, openwa, readList, kv, route, sendWhatsApp, validPhone } from '../_lib.js';
import { accounts } from '../_db.js';
import { adminToken, adminView, getGlobal, isAdmin, saveGlobal } from '../_global.js';
import { loadReq, saveReq, sendCode, view } from './_exception.js';

// Admin panel API (Nikao's own admin only, checked on every call):
// login  → { password }: a token for 12 hours; 5 tries in 15 minutes from one address
// list   → open exception requests (with who asked), the global lists and recent
//          self-approved loosenings (users with no partner)
// decide → { reqId, approve, note }: a request now goes straight to the partner (or
//          waits 24 h when self-approved); the admin may still say no before it applies.
//          Old 'pending-admin' requests: approve sends the partner a WhatsApp code.
// global → { global: { allow?, allowKeywords?, block?, blockKeywords?, blockApps? } }: a given allow list replaces
//          the old one; block entries are only added. Blocks come back as counts, never as entries.
// users  → every account, newest first: email, partner, blocks, last check-in (never names or sites)
// whatsapp → the state of the OpenWA session that sends Nikao's messages, with the QR to scan when it waits for one
// whatsapp-start | whatsapp-restart → start the session (restart stops it first, for a session that hangs)
// whatsapp-test → { phone }: sends one test message
export default route(async ({ admin, password, op = 'list', reqId, approve, note, global, phone }, req) => {
  if (op === 'login') {
    if (await limited(`admin:rl:${clientIp(req)}`, 5, 900)) return [429, { error: 'Too many tries. Wait 15 minutes.' }];
    const token = adminToken(password);
    return token ? [200, { token }] : [403, { error: 'Wrong password.' }];
  }
  if (!isAdmin(admin)) return [403, { error: 'Admins only.' }];

  if (op === 'list') {
    const rids = (await kv('SMEMBERS', 'exreqs:pending')) ?? [];
    const reqs = (await Promise.all(rids.map(loadReq))).filter((r) => r && ['pending-admin', 'approved'].includes(r.status)).sort((x, y) => x.created - y.created);
    const who = async (acct) => {
      const u = JSON.parse((await kv('GET', `acct:${acct}`)) ?? 'null');
      return { name: '', email: u?.email ?? '', hasPartner: !!u?.partner };
    };
    return [200, { requests: await Promise.all(reqs.map(async (r) => ({ ...view(r), user: await who(r.acct) }))), global: adminView(await getGlobal()), selfLog: await readList('selflog:all', 50) }];
  }

  if (op === 'decide') {
    const r = await loadReq(reqId);
    if (!r) return [404, { error: 'Request not found.' }];
    await kv('SREM', 'exreqs:pending', r.id);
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
      const owner = JSON.parse((await kv('GET', `acct:${r.acct}`)) ?? 'null');
      // The partner gets the code now; without a partner the user is told to add one, then asks again.
      if (owner) await sendCode(decided, owner).then(() => (partner = 'sent'), () => {});
    }
    return [200, { request: view(decided), partner }];
  }

  if (op === 'global') return [200, { global: adminView(await saveGlobal(global ?? {})) }];
  if (op === 'users') {
    // What the admin manages, never what a user browses: no sites, words or names.
    const docs = await (await accounts()).find({}, { projection: { email: 1, created: 1, partner: 1, partners: 1, watching: 1, 'policy.blocks.id': 1, 'policy.strict': 1, 'policy.categories': 1, 'settings.goals': 1 } }).sort({ created: -1 }).limit(2000).toArray();
    const users = await Promise.all(docs.map(async (u) => ({
      id: u._id.slice(0, 6), email: u.email ?? '', created: u.created ?? 0, hasPartner: !!u.partner || !!u.partners?.length, watching: (u.watching ?? []).length,
      blocks: u.policy?.blocks?.length ?? 0, strict: !!u.policy?.strict, filters: Object.entries(u.policy?.categories ?? {}).filter(([, on]) => on).map(([k]) => k),
      seen: Number(await kv('GET', `hb:${u._id}`)) || 0,
    })));
    return [200, { users }];
  }

  if (op.startsWith('whatsapp')) {
    if (!process.env.OPENWA_BASE_URL) return [200, { configured: false }];
    try {
      if (op === 'whatsapp-test') {
        if (!validPhone(phone)) return [400, { error: 'Give a phone number with the country code, e.g. +370…' }];
        await sendWhatsApp(phone, 'This is a test message from Nikao. Sending works.');
        return [200, { sent: true }];
      }
      if (op === 'whatsapp-restart') await openwa('/stop', 'POST');
      if (op !== 'whatsapp') {
        const r = await openwa('/start', 'POST');
        if (!r.ok) return [200, { configured: true, reachable: true, error: r.body.message ?? `OpenWA answered ${r.status}` }];
      }
      const s = await openwa();
      if (!s.ok) return [200, { configured: true, reachable: true, error: s.body.message ?? `OpenWA answered ${s.status}` }];
      // OpenWA can keep the state "initializing" while a QR code waits: ask for the code in every state but "ready".
      const qr = s.body.status === 'ready' ? null : (await openwa('/qr')).body.qrCode ?? null;
      return [200, { configured: true, reachable: true, status: qr ? 'qr_ready' : s.body.status, phone: s.body.phone ?? s.body.phoneNumber ?? '', name: s.body.name ?? '', qr }];
    } catch (e) {
      // Not reachable (down, wrong address, timeout): the page says so instead of a generic error.
      return [200, { configured: true, reachable: false, error: String(e.message ?? e) }];
    }
  }
  return [400, { error: 'Unknown request.' }];
});
