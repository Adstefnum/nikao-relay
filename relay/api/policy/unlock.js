import { randomInt, randomUUID } from 'node:crypto';
import { account, limited, linked, redis, route, sendWhatsApp } from '../_lib.js';
import { partnerOf } from '../account/_event.js';
import { notifyPartners } from '../account/_partner.js';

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
  await redis('SET', `unlock:${nonce}`, JSON.stringify({ id, code, reasons: shown, at: Date.now() }), 'EX', 3600);
  await redis('SADD', `unlocks:${id}`, nonce); // the partner view lists these
  await redis('EXPIRE', `unlocks:${id}`, 3600);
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
