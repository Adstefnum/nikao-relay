import { applyEdit, SELF_SENTENCE, settle } from '../../../shared/engine.js';
import { account, linked, logSelf, redis, route, saveAccount, sendWhatsApp } from '../_lib.js';
import { isAdmin } from '../_global.js';

export const CHANGE_PARTNER = 'Change accountability partner';

// Every change goes through applyEdit here, so the lock holds even if a device is
// tampered with: every loosening needs the partner's yes (their code, or Approve in
// the partner view), or is refused while a date lock runs. With no partner the user
// approves it by typing SELF_SENTENCE, and it waits 24 hours. Allowed sites and keywords only
// come through an exception request (account/exception), which Nikao's admin
// approves first; only the admin may add them here.
export default route(async ({ id, key, policy, proof = {}, partnerToken }) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account. Link this device again.' }];
  if (!policy || typeof policy !== 'object' || !Array.isArray(policy.blocks)) return [400, { error: 'Bad policy.' }];
  if (JSON.stringify(policy).length > 900_000) return [413, { error: 'Too big. Use list subscriptions for huge lists.' }];

  // Partner code: at most 5 tries per code, and it only approves the changes the
  // partner was shown (unlock.js stores them with the code).
  let approved = null;
  if (typeof proof.nonce === 'string' && proof.nonce) {
    const u = JSON.parse((await redis('GET', `unlock:${proof.nonce}`)) ?? 'null');
    if (!u || u.id !== id) {
      const no = await redis('GET', `unlock:no:${proof.nonce}`);
      return [400, { error: no ? 'Your partner said no to this change.' : 'That code has expired. Ask your partner again.' }];
    }
    // The partner tapped Approve in the partner view: no code needed.
    if (!u.approved && !proof.code) return [400, { error: 'Your partner has not approved this yet.' }];
    if (!u.approved && u.code !== String(proof.code)) {
      if ((await redis('INCR', `unlock:fail:${proof.nonce}`)) >= 5) await redis('DEL', `unlock:${proof.nonce}`);
      return [400, { error: "That code doesn't match. Ask your partner again." }];
    }
    await redis('DEL', `unlock:${proof.nonce}`);
    approved = new Set(u.reasons ?? []);
  }

  // The partner is bound once; replacing or removing them is itself a loosening
  // that needs the current partner's code.
  const wantsChange = partnerToken !== undefined && partnerToken !== null && partnerToken !== a.partner;
  if (wantsChange && (typeof partnerToken !== 'string' || !partnerToken)) return [400, { error: 'That partner link is not valid.' }];
  const newPartner = wantsChange ? partnerToken : null;
  if (newPartner && linked(a) && !approved?.has(CHANGE_PARTNER)) {
    return [403, { error: "Changing your accountability partner needs your current partner's code.", reasons: [CHANGE_PARTNER] }];
  }
  if (newPartner && !(await redis('GET', `tok:${newPartner}`))) return [400, { error: 'That partner link is not valid.' }];

  const prev = settle(a.policy);
  // Older apps don't know allowKeywords: keep the approved ones instead of dropping them.
  if (!Array.isArray(policy.allowKeywords)) policy = { ...policy, allowKeywords: prev.allowKeywords ?? [] };
  const added = (k) => (Array.isArray(policy[k]) ? policy[k] : []).some((x) => !(prev[k] ?? []).map((y) => String(y).toLowerCase()).includes(String(x).toLowerCase()));
  if ((added('allow') || added('allowKeywords')) && !isAdmin(a)) {
    return [403, { error: 'Allowed sites and words come through "Request an exception". Nikao checks them first, then your partner.' }];
  }

  const self = typeof proof.sentence === 'string' && proof.sentence.trim().toLowerCase() === SELF_SENTENCE.toLowerCase();
  const r = applyEdit(a.policy, policy, Date.now(), { partner: !!approved, hasPartner: !!newPartner || linked(a), self });
  if (approved && !r.reasons.every((x) => approved.has(x))) {
    return [400, { error: 'Your partner approved different changes. Ask again for these.', reasons: r.reasons }];
  }
  const partner = newPartner ?? a.partner;
  await saveAccount(id, { ...a, policy: r.policy, partner });
  if (r.status === 'pending' && r.policy.pending?.self) await logSelf(id, a, r.reasons, r.policy.pending.applyAt);

  // Accountability: the partner hears about every loosening that went through.
  if (r.reasons.length && (r.status === 'applied' || r.status === 'pending') && partner) {
    const bound = JSON.parse((await redis('GET', `tok:${partner}`)) ?? 'null');
    if (bound && !(await redis('SISMEMBER', 'stopped', bound.phone))) {
      const when = r.status === 'pending' ? 'will take effect after the lock delay' : 'just took effect';
      await sendWhatsApp(bound.phone, `${bound.user} changed their Nikao blocks. This ${when}:\n• ${r.reasons.join('\n• ')}\n\nMaybe check in with them. — Nikao`).catch(() => {});
    }
  }
  return [200, r];
});
