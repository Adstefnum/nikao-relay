import { createHmac, timingSafeEqual } from 'node:crypto';
import { redis, sendWhatsApp } from './_lib.js';

// OpenWA webhook (event: message.received). A partner replying STOP revokes every
// token bound to their number and blocks future opt-in codes to it.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;

  const expected = 'sha256=' + createHmac('sha256', process.env.OPENWA_WEBHOOK_SECRET ?? '').update(raw).digest('hex');
  const got = String(req.headers['x-openwa-signature'] ?? '');
  if (!process.env.OPENWA_WEBHOOK_SECRET || got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    return res.status(401).end();
  }

  const { event, data } = JSON.parse(raw);
  if (event !== 'message.received' || data?.fromMe || data?.isGroup) return res.status(200).end();
  if (String(data?.body ?? '').trim().toUpperCase() !== 'STOP') return res.status(200).end();

  // ponytail: assumes `from` is "<digits>@c.us"; WhatsApp @lid ids would need a lookup.
  const phone = '+' + String(data.from).split('@')[0];
  const tokens = (await redis('SMEMBERS', `ptok:${phone}`)) ?? [];
  for (const t of tokens) await redis('DEL', `tok:${t}`);
  await redis('DEL', `ptok:${phone}`);
  await redis('SADD', 'stopped', phone);
  await sendWhatsApp(phone, "You're removed. Nikao won't message you again.");
  res.status(200).end();
}
