import { randomUUID } from 'node:crypto';
import { limited, kv, route } from '../_lib.js';

// Code matches → partner opted in. Returns a token bound to that partner only.
export default route(async ({ nonce, code }) => {
  if (typeof nonce !== 'string' || typeof code !== 'string') return [400, { error: 'Missing code.' }];
  if (await limited(`rl:verify:${nonce}`, 5, 600)) {
    await kv('DEL', `pending:${nonce}`);
    return [429, { error: 'Too many tries. Send a new code.' }];
  }

  const pending = JSON.parse((await kv('GET', `pending:${nonce}`)) ?? 'null');
  if (!pending) return [400, { error: 'That code has expired. Send a new one.' }];
  if (await kv('SISMEMBER', 'stopped', pending.phone)) return [403, { error: 'This number has asked not to receive Nikao messages.' }];
  if (pending.code !== code) return [400, { error: "That code doesn't match. Check it with your partner." }];

  const token = randomUUID();
  await kv('SET', `tok:${token}`, JSON.stringify({ phone: pending.phone, user: pending.user }));
  await kv('SADD', `ptok:${pending.phone}`, token); // index for STOP
  await kv('DEL', `pending:${nonce}`);
  return [200, { token }];
});
