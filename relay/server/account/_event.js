import { account, baseUrl, limited, kv, route, sendWhatsApp } from '../_lib.js';
import { logAlert, ringAlarm } from './_partner.js';
import { cleanDomain } from '../_global.js';
import { UNINSTALL, useUnlock } from '../policy/unlock.js';

// A blocked try, reported by a device: the rule's name and, from browsers, the site's host
// (never the page or the search). It
// feeds the partner's weekly digest and a count per account per local day (all
// devices). Devices post one try per 60 s (shared/tries.js); the relay merges tries
// from different devices within 60 s too. On every try the partner is WhatsApped at
// once (the moment to reach out is now, not on Sunday; one try can be the one that got
// through). The loud call alarm rings at most once every 3 hours. The message says which rules
// the tries hit (never the site or app), so an install or a browser isn't read as porn.
// A try that reaches the relay late (offline queue, iPhone shield) counts, but sends nothing.
// maxPerHour: a hard cap on partner WhatsApps per account, on server time only. `at` comes from
// the device, so a forged stream of tries 61 s apart would otherwise send without limit.
export const DAILY = { alertAt: 1, collapseMs: 60_000, repeatSec: 3 * 3600, lateMs: 15 * 60_000, maxPerHour: 12 };

// Rules whose name alone doesn't say what happened.
const MEANS = {
  'Install guard': 'installing an app',
  'Unsupported browser': "opening a browser Nikao can't check",
  'Browser extension': 'a browser without the Nikao extension',
  'Strict mode': 'opening locked settings',
  'Private browsing': 'a private tab',
  'Image filter': 'a picture the filter hid',
  'Screen Time': 'an app or site blocked on the iPhone',
};
/**
 * "• Adult content: 2, on trello.com, google.com\n• Install guard (installing an app): 1", most
 * first. `sites` = flat ["rule\tsite", n, …]: the partner sees where, so a word on a work site
 * doesn't read like porn.
 */
export const breakdown = (flat, sites = []) => {
  const rows = [];
  for (let i = 0; i < flat.length; i += 2) rows.push([flat[i], Number(flat[i + 1])]);
  const where = {};
  for (let i = 0; i < sites.length; i += 2) {
    const [r, site] = sites[i].split('\t');
    (where[r] ??= []).push([site, Number(sites[i + 1])]);
  }
  const on = (r) => (where[r] ? `, on ${where[r].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([h]) => h).join(', ')}` : '');
  return rows.sort((x, y) => y[1] - x[1]).map(([r, c]) => `• ${r}${MEANS[r] ? ` (${MEANS[r]})` : ''}: ${c}${on(r)}`).join('\n');
};

/** Monday of this week (UTC), the key the weekly counts live under. */
export const weekOf = (t = Date.now()) => {
  const d = new Date(t);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/** The partner's phone, unless they have none or sent STOP. */
export async function partnerOf(a) {
  if (!a.partner) return null;
  const bound = JSON.parse((await kv('GET', `tok:${a.partner}`)) ?? 'null');
  return bound && !(await kv('SISMEMBER', 'stopped', bound.phone)) ? bound : null;
}

// Ways around Nikao the phone reports ({type, detail, at}). The partner hears at once,
// at most once per type per hour. Only this fixed text is sent, never the device's detail.
export const TAMPER = {
  admin_off: 'switched off the uninstall protection, so Nikao can now be uninstalled',
  blocker_off: 'switched off the Nikao blocker',
  vpn_off: "had Nikao's DNS filter switched off or replaced by another VPN",
  notif_off: "switched off Nikao's notification filter",
  private_dns: 'turned on Private DNS, which can get around the filter',
  adb: 'turned on USB debugging, which can be used to remove Nikao',
  auto_time: 'turned off automatic date and time, which can end time limits early',
  clock: "changed the phone's clock, which can end time limits early",
  missed_boot: 'started the phone without Nikao running (maybe safe mode)',
  user_switch: 'switched to another user on the phone, where Nikao does not run',
  work_profile: 'has a work profile or second space, where Nikao does not run',
};
/** A device that was protected and is silent this long gets the partner alerted (daily cron). */
export const SILENT_MS = 24 * 3600_000;

async function tamper(id, a, t) {
  const type = typeof t?.type === 'string' && t.type in TAMPER ? t.type : null;
  if (!type) return [400, { error: 'Unknown tamper type.' }];
  const k = `tries:${id}:${weekOf()}`;
  await kv('HINCRBY', k, 'Tried to get around Nikao', 1);
  await kv('EXPIRE', k, 40 * 86400);
  await kv('SADD', 'digest', id);
  if (await limited(`tamper:${id}:${type}`, 1, 3600)) return [200, { ok: true }];
  await logAlert(id, 'tamper', `The phone ${TAMPER[type]}`);
  const p = await partnerOf(a);
  if (p) await sendWhatsApp(p.phone, `Heads up: ${p.user}'s phone ${TAMPER[type]}. Please check in with them. — Nikao`).catch(() => {});
  return [200, { ok: true }];
}

// Heartbeats are kept per device: "id" for the phone, "id:device" for each computer
// (the daemon sends its own device id), so a phone that checks in can't hide a silent computer.
const DEVICE = /^[\w-]{8,40}$/;
const member = (id, device) => (typeof device === 'string' && DEVICE.test(device) ? `${id}:${device}` : id);
const MAX_DEVICES = 10; // computers per account, so one account can't flood the hourly check
const noun = (m) => (m.includes(':') ? 'computer' : 'phone'); // ponytail: only computers send a device id today

/** Device heartbeat (phone: every few hours; computer: hourly). A device that comes back after an alert says so. */
async function beat(id, a, device) {
  const m = member(id, device);
  if (m !== id && !(await kv('SISMEMBER', `hbdev:${id}`, device))) {
    if (((await kv('SMEMBERS', `hbdev:${id}`)) ?? []).length >= MAX_DEVICES) return [429, { error: 'Too many computers on this account.' }];
    await kv('SADD', `hbdev:${id}`, device);
  }
  await kv('SET', `hb:${m}`, String(Date.now()));
  await kv('SADD', 'hb', m);
  if (await kv('GET', `hbalert:${m}`)) {
    await kv('DEL', `hbalert:${m}`);
    const p = await partnerOf(a);
    if (p) await sendWhatsApp(p.phone, `${p.user}'s ${noun(m)} is back in touch with Nikao. — Nikao`).catch(() => {});
  }
  return [200, { ok: true }];
}

// ponytail: reads every heartbeat one by one; batch the reads if the set grows past a few thousand.
/** Hourly cron: alert the partner once for each protected device that went silent. */
export async function silentDevices(now = Date.now()) {
  let sent = 0;
  for (const m of (await kv('SMEMBERS', 'hb')) ?? []) {
    const last = Number(await kv('GET', `hb:${m}`));
    if (!last || now - last < SILENT_MS || (await kv('GET', `hbalert:${m}`))) continue;
    const a = JSON.parse((await kv('GET', `acct:${m.split(':')[0]}`)) ?? 'null');
    const p = a && (await partnerOf(a));
    if (!p) continue;
    await kv('SET', `hbalert:${m}`, '1');
    const d = noun(m);
    await sendWhatsApp(p.phone, `${p.user}'s ${d} has not checked in with Nikao for over a day. The ${d} may be off or offline, or Nikao may have been removed. Please check in with them. — Nikao`).then(() => sent++, () => {});
  }
  return sent;
}

/**
 * Uninstall from a computer with the partner's yes (unlock.js, reason UNINSTALL): the code
 * is used up, the partner hears it went ahead, and the computer stops being watched for silence.
 */
async function uninstall(id, a, { nonce, code, device }) {
  // A computer's own id only: never the phone's heartbeat (member() falls back to it).
  if (typeof device !== 'string' || !DEVICE.test(device)) return [400, { error: 'Unknown computer.' }];
  const approved = await useUnlock(id, { nonce, code });
  if (Array.isArray(approved)) return approved;
  if (!approved.has(UNINSTALL)) return [400, { error: 'Your partner approved a different change. Ask again to uninstall.' }];
  const m = member(id, device);
  await kv('SREM', 'hb', m);
  await kv('DEL', `hb:${m}`);
  await kv('DEL', `hbalert:${m}`);
  await kv('SREM', `hbdev:${id}`, device);
  await logAlert(id, 'tamper', 'Nikao was uninstalled from a computer, with your OK');
  const p = await partnerOf(a);
  if (p) await sendWhatsApp(p.phone, `${p.user} is uninstalling Nikao from their computer with your code. — Nikao`).catch(() => {});
  return [200, { ok: true }];
}

/** The device's local day if it can be today somewhere on Earth (UTC-12 … UTC+14), else null. */
export function validDay(day, now = Date.now()) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const lo = new Date(now - 12 * 3600_000).toISOString().slice(0, 10);
  const hi = new Date(now + 14 * 3600_000).toISOString().slice(0, 10);
  return day >= lo && day <= hi ? day : null;
}

/**
 * Counts a try for the day; on every try the partner hears at once on WhatsApp, and
 * a loud alarm rings on their devices (partner view) at most once every 3 hours.
 */
async function daily(id, a, day, at, now, rule, site, base) {
  const k = `tday:${id}:${day}`;
  const last = Number(await kv('GET', `tlast:${id}`)) || 0;
  if (Math.abs(at - last) < DAILY.collapseMs) return Number(await kv('GET', k)) || 0;
  const n = await kv('INCR', k);
  await kv('EXPIRE', k, 3 * 86400);
  await kv('SET', `tlast:${id}`, String(at), 'EX', 3600);
  await kv('HINCRBY', `tdayr:${id}:${day}`, rule, 1);
  await kv('EXPIRE', `tdayr:${id}:${day}`, 3 * 86400);
  if (site) {
    await kv('HINCRBY', `tdays:${id}:${day}`, `${rule}\t${site}`, 1);
    await kv('EXPIRE', `tdays:${id}:${day}`, 3 * 86400);
  }
  await logAlert(id, 'try', rule);
  if (n < DAILY.alertAt || now - at > DAILY.lateMs) return n;
  const p = await partnerOf(a);
  if (!p && !a.partners?.length) return n;
  if (await limited(`trywa:${id}`, DAILY.maxPerHour, 3600)) return n;
  const what = breakdown((await kv('HGETALL', `tdayr:${id}:${day}`)) ?? [], (await kv('HGETALL', `tdays:${id}:${day}`)) ?? []);
  if (p) await sendWhatsApp(p.phone, `${p.user} has hit their Nikao blocks ${n} ${n === 1 ? 'time' : 'times'} today:\n${what}\n\nA word on an ordinary site can be an accident. Please call them and ask. — Nikao`).catch(() => {});
  // The alarm: one key per day; the first alarm sets it, and it lapses after 3 hours.
  if ((await kv('SET', `talert:${id}:${day}`, String(now), 'NX', 'EX', DAILY.repeatSec)) !== 'OK') return n;
  await logAlert(id, 'alarm', `${n} ${n === 1 ? 'try' : 'tries'} today: the call alarm went off`);
  await ringAlarm(id, a, n, base);
  return n;
}

/** The partner the block screen offers to call (from the onboarding answers), if one is linked. */
async function callee(a) {
  const p = await partnerOf(a);
  return p ? { name: 'your partner', phone: p.phone } : null;
}

export default route(async ({ id, key, rule, site, day, at, tamper: t, beat: hb, device, uninstall: un, last }, req) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account. Link this device again.' }];
  if (t) return tamper(id, a, t);
  if (hb) return beat(id, a, device);
  if (un) return uninstall(id, a, { ...un, device });
  // "Clean for" on every device: the newest try from any device (the lowest clean time), never one device's own.
  if (last) return [200, { lastTry: Number(await kv('GET', `lasttry:${id}`)) || 0 }];
  const name = typeof rule === 'string' && rule.trim() ? rule.trim().slice(0, 40) : 'Blocked';
  const k = `tries:${id}:${weekOf()}`;
  await kv('HINCRBY', k, name, 1);
  await kv('EXPIRE', k, 40 * 86400);
  await kv('SADD', 'digest', id);

  // Older apps send no day: their tries count for the digest only.
  const now = Date.now();
  const when = Number.isFinite(at) ? Math.min(at, now) : now;
  const lastTry = Math.max(when, Number(await kv('GET', `lasttry:${id}`)) || 0);
  await kv('SET', `lasttry:${id}`, String(lastTry));
  const d = now - when < 86_400_000 ? validDay(day, now) : null;
  const today = d ? await daily(id, a, d, when, now, name, cleanDomain(site), baseUrl(req)) : 0;
  return [200, { ok: true, today, lastTry, partner: await callee(a) }];
});
