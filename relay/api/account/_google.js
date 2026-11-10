import { randomBytes } from 'node:crypto';
import { defaultPolicy } from '../../../shared/engine.js';
import { account, clientIp, googleUser, hashKey, limited, open, redis, route, saveAccount, seal } from '../_lib.js';
import { isAdmin } from '../_global.js';

// Sign in with Google. The first sign-in keeps this device's account (if it has
// one) or makes a new one; every later sign-in, on any device, gets that same
// account back, with the onboarding answers saved on it.
export default route(async ({ idToken, current }, req) => {
  if (await limited(`rl:google:${clientIp(req)}`, 20, 3600)) return [429, { error: 'Too many sign-ins from here. Try later.' }];
  const g = await googleUser(idToken);
  if (!g) return [401, { error: 'Google sign-in failed. Try again.' }];
  const email = g.verified ? g.email.toLowerCase() : ''; // only a verified email can make an admin (ADMIN_EMAILS)

  const known = JSON.parse((await redis('GET', `google:${g.sub}`)) ?? 'null');
  if (known) {
    const key = open(known.key);
    const a = await account(known.id, key);
    if (a) {
      if (a.email !== email) await saveAccount(known.id, { ...a, email });
      return [200, { id: known.id, key, settings: a.settings ?? null, email: g.email, isAdmin: isAdmin({ ...a, email }), watching: (a.watching ?? []).length }];
    }
  }

  let id, key, a;
  if (current && (a = await account(current.id, current.key))) ({ id, key } = current);
  else {
    id = randomBytes(9).toString('base64url');
    key = randomBytes(24).toString('base64url');
    a = { keyHash: hashKey(key), policy: defaultPolicy(), partner: null, created: Date.now() };
  }
  await saveAccount(id, { ...a, google: g.sub, email });
  await redis('SET', `google:${g.sub}`, JSON.stringify({ id, key: seal(key) }));
  return [200, { id, key, settings: a.settings ?? null, email: g.email, isAdmin: isAdmin({ ...a, google: g.sub, email }), watching: (a.watching ?? []).length }];
});
