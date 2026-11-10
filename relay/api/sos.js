import { limited, redis, route, sendWhatsApp } from './_lib.js';

// The tap. Only ever messages the partner bound to this token.
export default route(async ({ token }) => {
  if (typeof token !== 'string') return [400, { error: 'Missing token.' }];
  const bound = JSON.parse((await redis('GET', `tok:${token}`)) ?? 'null');
  if (!bound || (await redis('SISMEMBER', 'stopped', bound.phone))) return [401, { error: 'Partner not set up. Redo the partner step.' }];
  if (await limited(`rl:sos:${token}`, 10, 3600)) return [429, { error: 'Too many alerts this hour.' }];

  await sendWhatsApp(bound.phone, `${bound.user} is having a rough moment. Please call them if you can. — Nikao`);
  return [200, { ok: true }];
});
