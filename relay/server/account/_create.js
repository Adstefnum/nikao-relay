import { randomBytes } from 'node:crypto';
import { defaultPolicy } from '../../../shared/engine.js';
import { clientIp, hashKey, limited, route, saveAccount } from '../_lib.js';

// New blocking account. The id goes into DNS URLs (filtering only); the key is
// needed to read or change the policy. Both stay on the user's devices.
export default route(async ({ policy }, req) => {
  if (await limited(`rl:acct:${clientIp(req)}`, 5, 3600)) return [429, { error: 'Too many accounts from here. Try later.' }];
  const id = randomBytes(9).toString('base64url');
  const key = randomBytes(24).toString('base64url');
  await saveAccount(id, { keyHash: hashKey(key), policy: policy ?? defaultPolicy(), partner: null, created: Date.now() });
  return [200, { id, key }];
});
