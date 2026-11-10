import { randomInt, randomUUID } from 'node:crypto';
import { cleanName, clientIp, limited, redis, route, sendWhatsApp, validPhone } from '../_lib.js';

// Sends the partner a one-time code. Giving it to the user is their opt-in.
// The code is bound to a nonce only this requester holds, so nobody else can
// overwrite or brute-force someone's pending setup.
export default route(async ({ userName, partnerName, partnerPhone }, req) => {
  // Onboarding no longer asks for names; both are optional. Messages fall back to neutral words.
  const user = cleanName(userName) || 'Your friend';
  const partner = cleanName(partnerName);
  if ((userName && !cleanName(userName)) || (partnerName && !partner)) return [400, { error: 'Names can only use letters, spaces, hyphens and apostrophes.' }];
  if (!validPhone(partnerPhone)) return [400, { error: 'Check the number (include the country code, e.g. +370…).' }];
  // ponytail: IP + global caps stand in for app attestation; add Play Integrity if abused.
  if (
    (await limited(`rl:start:ip:${clientIp(req)}`, 10, 3600)) ||
    (await limited(`rl:start:${partnerPhone}`, 3, 600)) ||
    (await limited('rl:start:global', 200, 3600))
  ) return [429, { error: 'Too many codes sent. Try again later.' }];
  if (await redis('SISMEMBER', 'stopped', partnerPhone)) return [403, { error: 'This number has asked not to receive Nikao messages.' }];

  const nonce = randomUUID();
  const code = String(randomInt(100000, 1000000));
  await redis('SET', `pending:${nonce}`, JSON.stringify({ code, user, phone: partnerPhone }), 'EX', 600);
  await sendWhatsApp(
    partnerPhone,
    `Hi${partner ? ` ${partner}` : ''}, ${user === 'Your friend' ? 'someone you know (they should have told you first)' : user} wants you as their accountability partner on Nikao.\n\n` +
      `If you agree, give them this code: ${code}\n\n` +
      `When they're struggling, they tap a tag and you get a message here asking you to call them. ` +
      `Save this number so you don't miss it. Reply STOP at any time to stop all Nikao messages.`,
  );
  return [200, { nonce }];
});
