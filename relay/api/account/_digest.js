import { redis, sendWhatsApp } from '../_lib.js';
import { partnerOf, silentDevices, weekOf } from './_event.js';

// Weekly partner digest (Vercel cron, Sunday evening): counts per rule, no sites.
// ?check=heartbeats (daily cron): alert partners of protected phones that went silent.
export default async (req, res) => {
  if (!process.env.CRON_SECRET || req.headers?.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).json({ error: 'cron only' });
  if (req.query?.check === 'heartbeats') return res.status(200).json({ sent: await silentDevices() });
  let sent = 0;
  for (const id of (await redis('SMEMBERS', 'digest')) ?? []) {
    const a = JSON.parse((await redis('GET', `acct:${id}`)) ?? 'null');
    const p = a && (await partnerOf(a));
    if (!p) continue;
    const flat = (await redis('HGETALL', `tries:${id}:${weekOf()}`)) ?? [];
    const counts = [];
    for (let i = 0; i < flat.length; i += 2) counts.push([flat[i], Number(flat[i + 1])]);
    counts.sort((x, y) => y[1] - x[1]);
    const total = counts.reduce((s, [, n]) => s + n, 0);
    const text = total
      ? `${p.user}'s week with Nikao: ${total} blocked tr${total === 1 ? 'y' : 'ies'}.\n${counts.map(([r, n]) => `• ${r}: ${n}`).join('\n')}\n\nAsk them how the week went. — Nikao`
      : `${p.user}'s week with Nikao: no blocked tries. Tell them well done. — Nikao`;
    await sendWhatsApp(p.phone, text).then(() => sent++, () => {});
  }
  return res.status(200).json({ sent });
};
