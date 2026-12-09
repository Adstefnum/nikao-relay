import { randomInt, randomUUID } from 'node:crypto';
import { account, limited, linked, kv, route, sendWhatsApp } from '../_lib.js';
import { partnerOf } from '../account/_event.js';
import { notifyPartners } from '../account/_partner.js';

export const UNINSTALL = 'Uninstall Nikao from a computer';

/**
 * Checks a partner's yes ({nonce, code}, or Approve in the partner view) and uses it up.
 * Returns the approved changes as a Set, or [status, body] to send back. At most 5 tries per code.
 */
export async function useUnlock(id, proof) {
  const u = typeof proof?.nonce === 'string' && proof.nonce ? JSON.parse((await kv('GET', `unlock:${proof.nonce}`)) ?? 'null') : null;
  if (!u || u.id !== id) {
    const no = proof?.nonce && (await kv('GET', `unlock:no:${proof.nonce}`));
    return [400, { error: no ? 'Your partner said no to this change.' : 'That code has expired. Ask your partner again.' }];
  }
  if (!u.approved && !proof.code) return [400, { error: 'Your partner has not approved this yet.' }];
  if (!u.approved && u.code !== String(proof.code)) {
    if ((await kv('INCR', `unlock:fail:${proof.nonce}`)) >= 5) await kv('DEL', `unlock:${proof.nonce}`);
    return [400, { error: "That code doesn't match. Ask your partner again." }];
  }
  await kv('DEL', `unlock:${proof.nonce}`);
  return new Set(u.reasons ?? []);
}

// Partner lock: the partner gets the list of loosenings and a code (WhatsApp), and
// sees the request in the partner view. Giving the code, or tapping Approve there,
// is their yes; put.js checks it.
export default route(async ({ id, key, reasons }) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account.' }];
  if (!linked(a)) return [400, { error: 'No accountability partner linked. Set one up first.' }];
  const bound = await partnerOf(a);
  if (!bound && !a.partners?.length) return [400, { error: 'Your partner is no longer linked.' }];
  if (await limited(`rl:unlock:${id}`, 3, 3600)) return [429, { error: 'Too many requests this hour.' }];

  const shown = (Array.isArray(reasons) ? reasons : []).slice(0, 20).map((r) => String(r).slice(0, 120));
  const list = shown.map((r) => `• ${r}`).join('\n');
  const nonce = randomUUID();
  const code = String(randomInt(100000, 1000000));
  await kv('SET', `unlock:${nonce}`, JSON.stringify({ id, code, reasons: shown, at: Date.now() }), 'EX', 3600);
  await kv('SADD', `unlocks:${id}`, nonce); // the partner view lists these
  await kv('EXPIRE', `unlocks:${id}`, 3600);
  const user = bound?.user ?? 'Your friend';
  if (bound) {
    await sendWhatsApp(
      bound.phone,
      `${user} is asking to loosen their Nikao blocks:\n${list}\n\nIf you agree after talking with them, give them this code: ${code}\nOr approve it in the Nikao app.\nIf not, just ignore this. — Nikao`,
    );
  }
  await notifyPartners(a, `${user} asks to loosen their blocks`, shown.join(', ')).catch(() => {});
  return [200, { nonce }];
});
