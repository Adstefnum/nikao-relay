// A local MongoDB (nikao_test) + captured WhatsApp sends; exercises opt-in → sos → STOP.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Readable } from 'node:stream';

process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/nikao_test'; // a local mongod; the database is dropped first
process.env.OPENWA_BASE_URL = 'http://wa';
process.env.OPENWA_WEBHOOK_SECRET = 'shh';
process.env.OPENWA_SESSION = 'nikao';
const waSessions = []; // OpenWA sessions the relay made
process.env.GOOGLE_CLIENT_IDS = 'web.apps.googleusercontent.com';
process.env.NIKAO_SECRET = 'test-secret';
const sent = [];
const pushes = []; // Expo push API calls
const repeats = []; // QStash publishes (alarm repeats)
// Google tokeninfo: "good:<sub>" is a valid token for our client, anything else is not.
const tokeninfo = (url) => {
  const t = new URL(url).searchParams.get('id_token');
  const ok = t.startsWith('good:');
  const sub = t.slice(5);
  return { ok, json: async () => ({ aud: 'web.apps.googleusercontent.com', iss: 'https://accounts.google.com', exp: String(Date.now() / 1000 + 600), sub, email: sub.includes('@') ? sub : 'me@example.com', email_verified: 'true' }) };
};
globalThis.fetch = async (url, { body } = {}) => {
  if (url.startsWith('https://oauth2.googleapis.com/')) return tokeninfo(url);
  if (url.startsWith('https://exp.host/')) return pushes.push(...JSON.parse(body)), { ok: true, json: async () => ({ data: [] }) };
  if (url.startsWith('https://qstash.upstash.io/')) return repeats.push({ url, body: JSON.parse(body) }), { ok: true };
  // OpenWA: no session yet; the relay makes "nikao" once, then sends through its id.
  if (url === 'http://wa/api/sessions') return body ? (waSessions.push(JSON.parse(body)), { ok: true, json: async () => ({ id: 'id-nikao' }) }) : { ok: true, json: async () => ({ data: waSessions.map((s) => ({ ...s, id: 'id-nikao' })) }) };
  if (!url.startsWith('http://wa/api/sessions/id-nikao/')) throw new Error(`unexpected fetch ${url}`);
  return sent.push(JSON.parse(body)), { ok: true };
};

const { kv, accounts, closeDb } = await import('./server/_db.js');
await (await accounts()).s.db.dropDatabase();
after(closeDb);
/** Everything stored, as one string (to prove what is never stored). */
const dumpAll = async (keep = () => true) => {
  const { db } = (await accounts()).s;
  const docs = [...(await db.collection('accounts').find().toArray()), ...(await db.collection('kv').find().toArray())];
  return JSON.stringify(docs.filter((d) => keep(String(d._id))));
};

const call = async (mod, body, headers = {}) => {
  const { default: handler } = await import(mod);
  let out;
  await handler({ method: 'POST', body, headers }, { status: (s) => ({ json: (j) => (out = [s, j]), end: () => (out = [s]) }) });
  return out;
};
const webhook = async (payload) => {
  const raw = JSON.stringify(payload);
  const req = Object.assign(Readable.from([raw]), {
    method: 'POST',
    headers: { 'x-openwa-signature': 'sha256=' + createHmac('sha256', 'shh').update(raw).digest('hex') },
  });
  const { default: handler } = await import('./server/whatsapp.js');
  let status;
  await handler(req, { status: (s) => ({ end: () => (status = s) }) });
  return status;
};

const phone = '+37061234567';
let token;

test('opt-in then sos messages only the bound partner', async () => {
  const [s1, { nonce }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: phone });
  assert.equal(s1, 200);
  const code = sent[0].text.match(/\d{6}/)[0];
  assert.equal(sent[0].chatId, '37061234567@c.us');

  assert.equal((await call('./server/partner/verify.js', { nonce: 'someone-else', code }))[0], 400);
  assert.equal((await call('./server/partner/verify.js', { nonce, code: '000000' }))[0], 400);
  const [s2, body] = await call('./server/partner/verify.js', { nonce, code });
  assert.equal(s2, 200);
  token = body.token;

  assert.equal((await call('./server/sos.js', { token: 'forged' }))[0], 401);
  assert.equal((await call('./server/sos.js', { token }))[0], 200);
  assert.match(sent.at(-1).text, /^Ade is having a rough moment/);
});

test('names with links or symbols are rejected', async () => {
  for (const userName of ['visit evil.com', 'Ade <a>', 'http://x']) {
    assert.equal((await call('./server/partner/start.js', { userName, partnerName: 'Tolu', partnerPhone: phone }))[0], 400);
  }
  assert.equal((await call('./server/partner/start.js', { userName: 'A', partnerName: 'B', partnerPhone: '0612' }))[0], 400);
});

test('STOP revokes tokens and blocks new codes; bad signature ignored', async () => {
  const msg = { event: 'message.received', data: { from: '37061234567@c.us', body: ' stop ', fromMe: false, isGroup: false } };
  const { default: handler } = await import('./server/whatsapp.js');
  let status;
  const forged = Object.assign(Readable.from([JSON.stringify(msg)]), { method: 'POST', headers: { 'x-openwa-signature': 'sha256=00' } });
  await handler(forged, { status: (s) => ({ end: () => (status = s) }) });
  assert.equal(status, 401);

  assert.equal(await webhook(msg), 200);
  assert.equal((await call('./server/sos.js', { token }))[0], 401);
  assert.equal((await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: phone }))[0], 403);
});

test('a code pending before STOP cannot be redeemed', async () => {
  const other = '+37069999999';
  const [, { nonce }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: other });
  const code = sent.at(-1).text.match(/\d{6}/)[0];
  await webhook({ event: 'message.received', data: { from: '37069999999@c.us', body: 'STOP' } });
  assert.equal((await call('./server/partner/verify.js', { nonce, code }))[0], 403);
});

// ---- blocking accounts

import { defaultPolicy, newBlock } from '../shared/engine.js';
import { buildQuery, records } from '../shared/dns.js';

test('policy sync: tighten applies, loosen waits for the lock, partner code unlocks', async () => {
  const p = { ...defaultPolicy(), categories: { adult: true, bypass: true, gambling: true, dating: true }, blocks: [newBlock('B', { sites: ['x.com'] })], lock: { type: 'partner' } };
  const [, { id, key }] = await call('./server/account/_create.js', { policy: p });
  assert.equal((await call('./server/policy/get.js', { id, key: 'wrong' }))[0], 401);

  // Partner for accountability (fresh number; the earlier one sent STOP).
  const [, { nonce: pn }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: '+37061111111' });
  const [, { token: partnerToken }] = await call('./server/partner/verify.js', { nonce: pn, code: sent.at(-1).text.match(/\d{6}/)[0] });

  const tighter = { ...p, blocks: [{ ...p.blocks[0], sites: ['x.com', 'y.com'] }] };
  assert.equal((await call('./server/policy/put.js', { id, key, policy: tighter, partnerToken }))[1].status, 'applied');

  const looser = { ...tighter, categories: { ...tighter.categories, gambling: false } };
  assert.equal((await call('./server/policy/put.js', { id, key, policy: looser }))[1].status, 'needs-partner');
  assert.equal((await call('./server/policy/get.js', { id, key }))[1].policy.categories.gambling, true);

  const [, { nonce }] = await call('./server/policy/unlock.js', { id, key, reasons: ['Turn off Gambling'] });
  assert.match(sent.at(-1).text, /asking to loosen.*\n• Turn off Gambling/s);
  const code = sent.at(-1).text.match(/\d{6}/)[0];
  assert.equal((await call('./server/policy/put.js', { id, key, policy: looser, proof: { nonce, code: '000000' } }))[0], 400);
  const [, r] = await call('./server/policy/put.js', { id, key, policy: looser, proof: { nonce, code } });
  assert.equal(r.status, 'applied');
  assert.match(sent.at(-1).text, /changed their Nikao blocks/);
  assert.equal((await call('./server/policy/get.js', { id, key }))[1].policy.categories.gambling, false);
});

test('DoH endpoint blocks with the account policy; profile points at it', async () => {
  const [, { id }] = await call('./server/account/_create.js', { policy: defaultPolicy() });
  const { default: dns } = await import('./server/dns.js');
  const q = buildQuery('www.pornhub.com', 1);
  let out;
  await dns(
    { method: 'GET', url: `/dns/${id}?dns=${q.toString('base64url')}`, headers: { host: 'relay.test' } },
    { setHeader() {}, status: (s) => ({ end: (b) => (out = [s, b]) }) },
  );
  assert.equal(out[0], 200);
  assert.deepEqual([...records(out[1])[0][1]], [0, 0, 0, 0]);

  const { default: profile } = await import('./server/profile.js');
  let xml;
  await profile({ url: `/api/profile?id=${id}`, headers: { host: 'relay.test' } }, { setHeader() {}, status: () => ({ end: (b) => (xml = b) }) });
  assert.match(xml, new RegExp(`https://relay.test/dns/${id}`));
});

test('per-block partner lock is enforced by the relay even under a weak main lock', async () => {
  const b = newBlock('Installs', { apps: ['com.android.vending'], lock: { type: 'partner' } });
  const p = { ...defaultPolicy(), lock: { type: 'none' }, blocks: [b] };
  const [, { id, key }] = await call('./server/account/_create.js', { policy: p });
  const off = { ...p, blocks: [{ ...b, enabled: false }] };
  const [, r] = await call('./server/policy/put.js', { id, key, policy: off });
  assert.equal(r.status, 'needs-self', 'no partner linked: the user must approve it');
  assert.equal((await call('./server/policy/get.js', { id, key }))[1].policy.blocks[0].enabled, true);
  // A wrong sentence is no approval; the right one makes it wait 24 h, logged for the admin.
  assert.equal((await call('./server/policy/put.js', { id, key, policy: off, proof: { sentence: 'yes' } }))[1].status, 'needs-self');
  const { SELF_SENTENCE } = await import('../shared/engine.js');
  const [, w] = await call('./server/policy/put.js', { id, key, policy: off, proof: { sentence: SELF_SENTENCE } });
  assert.equal(w.status, 'pending');
  const stored = (await call('./server/policy/get.js', { id, key }))[1].policy;
  assert.equal(stored.blocks[0].enabled, true, 'still on while it waits');
  assert.ok(stored.pending.applyAt > Date.now() + 23 * 3600_000);
  assert.match((await kv('LRANGE', 'selflog:all', 0, 0))[0], /Remove or turn off/);
});

test('catalog endpoint serves the block lists devices swap in', async () => {
  const { default: catalog } = await import('./server/catalog.js');
  let out;
  await catalog({}, { setHeader() {}, status: (s) => ({ json: (j) => (out = [s, j]) }) });
  assert.equal(out[0], 200);
  assert.ok(out[1].CATEGORIES.adult.keywords.includes('stepmom'));
  assert.ok(out[1].CATEGORY_LISTS.adult[0].includes('hagezi'));
  assert.ok(out[1].ANDROID_GUARD.settingsText.includes('Private space'));
});

test('partner code: 5 wrong tries kill it, it only approves what the partner saw, partner swap needs it', async () => {
  const p = { ...defaultPolicy(), categories: { adult: true, bypass: true, gambling: true, dating: true }, lock: { type: 'partner' } };
  const [, { id, key }] = await call('./server/account/_create.js', { policy: p });
  const [, { nonce: pn }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: '+37062222222' });
  const [, { token }] = await call('./server/partner/verify.js', { nonce: pn, code: sent.at(-1).text.match(/\d{6}/)[0] });
  await call('./server/policy/put.js', { id, key, policy: p, partnerToken: token });

  // Swapping in another partner (e.g. a friend who says yes to anything) is refused.
  const [, { nonce: pn2 }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Me', partnerPhone: '+37063333333' });
  const [, { token: mine }] = await call('./server/partner/verify.js', { nonce: pn2, code: sent.at(-1).text.match(/\d{6}/)[0] });
  assert.equal((await call('./server/policy/put.js', { id, key, policy: p, partnerToken: mine }))[0], 403);
  assert.equal((await call('./server/policy/put.js', { id, key, policy: p, partnerToken: 'made-up' }))[0], 403);
  // An empty token must not clear the partner either.
  assert.equal((await call('./server/policy/put.js', { id, key, policy: p, partnerToken: '' }))[0], 400);
  assert.equal(JSON.parse(await kv('GET', `acct:${id}`)).partner, token);

  const looser = { ...p, categories: { ...p.categories, gambling: false } };
  let [, { nonce }] = await call('./server/policy/unlock.js', { id, key, reasons: ['Turn off Gambling'] });
  const code = sent.at(-1).text.match(/\d{6}/)[0];
  const wrong = code === '111111' ? '222222' : '111111';
  for (let i = 0; i < 5; i++) await call('./server/policy/put.js', { id, key, policy: looser, proof: { nonce, code: wrong } });
  assert.match((await call('./server/policy/put.js', { id, key, policy: looser, proof: { nonce, code } }))[1].error, /expired/);

  // A code for one change can't approve a bigger one.
  [, { nonce }] = await call('./server/policy/unlock.js', { id, key, reasons: ['Turn off Gambling'] });
  const code2 = sent.at(-1).text.match(/\d{6}/)[0];
  const evenLooser = { ...looser, categories: { ...looser.categories, dating: false } };
  assert.equal((await call('./server/policy/put.js', { id, key, policy: evenLooser, proof: { nonce, code: code2 } }))[0], 400);
  assert.equal((await call('./server/policy/get.js', { id, key }))[1].policy.categories.gambling, true);
});

test('list URLs: only public https block-list hosts are fetched server-side', async () => {
  const { safeListUrl } = await import('./server/_policy.js');
  assert.ok(safeListUrl('https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/nsfw-onlydomains.txt'));
  for (const bad of ['http://raw.githubusercontent.com/x', 'https://169.254.169.254/latest', 'https://localhost/x', 'https://raw.githubusercontent.com:8443/x', 'https://evil.example/x', 'file:///etc/passwd', 'nonsense']) {
    assert.equal(safeListUrl(bad), false, bad);
  }
});

test('google sign-in: same account on every device, onboarding saved on it', async () => {
  const [, mine] = await call('./server/account/_create.js', {});
  assert.equal((await call('./server/account/_google.js', { idToken: 'bad' }))[0], 401);
  // First sign-in keeps this device's account.
  const [s1, first] = await call('./server/account/_google.js', { idToken: 'good:g1', current: mine });
  assert.equal(s1, 200);
  assert.deepEqual([first.id, first.key], [mine.id, mine.key]);
  assert.ok(!(await dumpAll()).includes(mine.key), 'key stored encrypted');
  await call('./server/account/_settings.js', { ...mine, settings: { name: 'Stephen', cooldownMin: 10, voiceUri: 'file:///x', evil: 1 } });
  // A new device signs in and gets the same account and the answers back.
  const [, again] = await call('./server/account/_google.js', { idToken: 'good:g1' });
  assert.deepEqual([again.id, again.key], [mine.id, mine.key]);
  assert.deepEqual(again.settings, { cooldownMin: 10 });
  // Another Google user gets a different, new account.
  const [, other] = await call('./server/account/_google.js', { idToken: 'good:g2' });
  assert.notEqual(other.id, mine.id);
  assert.equal((await call('./server/account/_settings.js', { id: mine.id, key: 'wrong' }))[0], 401);
});

test('blocked tries: no sites stored, quick repeats are one try, weekly digest', async () => {
  // An account with a verified partner.
  const [, { nonce }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: '+37064444444' });
  const [, { token }] = await call('./server/partner/verify.js', { nonce, code: sent.at(-1).text.match(/\d{6}/)[0] });
  const [, acct] = await call('./server/account/_create.js', {}, { 'x-forwarded-for': '10.0.0.9' });
  const bind = await call('./server/policy/put.js', { ...acct, policy: (await call('./server/policy/get.js', acct))[1].policy, partnerToken: token });
  assert.equal(bind[0], 200, JSON.stringify(bind) + JSON.stringify(token));

  const before = sent.length;
  const day = new Date().toISOString().slice(0, 10);
  let r;
  for (let i = 0; i < 6; i++) r = await call('./server/account/_event.js', { ...acct, rule: i % 2 ? 'Adult content' : 'VPNs, proxies and private DNS', what: 'secret-site.com', day });
  assert.equal(sent.length, before + 1, 'six hits in one minute are one try: one alert');
  assert.equal(r[1].today, 1);
  assert.deepEqual(r[1].partner, { name: 'your partner', phone: '+37064444444' });
  assert.ok(!(await dumpAll()).includes('secret-site'), 'sites never stored');

  const { default: digest } = await import('./server/account/_digest.js');
  let out;
  const res = { status: (s) => ({ json: (j) => (out = [s, j]) }) };
  await digest({ headers: {} }, res);
  assert.equal(out[0], 401);
  process.env.CRON_SECRET = 'cron';
  await digest({ headers: { authorization: 'Bearer cron' } }, res);
  assert.equal(out[0], 200);
  const msg = sent.filter((m) => m.chatId.startsWith('37064444444')).at(-1).text;
  assert.match(msg, /6 blocked tries/);
  assert.match(msg, /Adult content: 3/);
});

test('daily tries: every try → one message, same try within 60 s → none, next day resets', async () => {
  const [, { nonce }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: '+37067777777' });
  const [, { token }] = await call('./server/partner/verify.js', { nonce, code: sent.at(-1).text.match(/\d{6}/)[0] });
  const [, acct] = await call('./server/account/_create.js', {}, { 'x-forwarded-for': '10.0.0.11' });
  await call('./server/policy/put.js', { ...acct, policy: (await call('./server/policy/get.js', acct))[1].policy, partnerToken: token });
  await call('./server/account/_settings.js', { ...acct, settings: { name: 'Ade', partnerName: 'Tolu', partnerPhone: '+37067777777' } });
  const toPartner = () => sent.filter((m) => m.chatId.startsWith('37067777777'));
  const realNow = Date.now;
  let now = Date.UTC(2026, 10, 7, 9, 0);
  Date.now = () => now;
  const day = () => new Date(now).toISOString().slice(0, 10);
  const tryAt = async (min) => {
    now = Date.UTC(2026, 10, 7, 9, 0) + min * 60_000;
    return (await call('./server/account/_event.js', { ...acct, rule: 'Adult content', what: 'secret-site.com', day: day(), at: now }))[1];
  };
  try {
    const n0 = toPartner().length;
    assert.equal((await tryAt(0)).today, 1);
    assert.equal(toPartner().length, n0 + 1, '1st try: one message');
    assert.equal(toPartner().at(-1).text, 'Ade has hit their Nikao blocks 1 time today:\n• Adult content: 1\n\nA word on an ordinary site can be an accident. Please call them and ask. — Nikao');
    assert.ok(!toPartner().at(-1).text.includes('secret'), 'no site');
    const second = await tryAt(5);
    assert.equal(second.today, 2);
    assert.deepEqual(second.partner, { name: 'your partner', phone: '+37067777777' });
    assert.equal(toPartner().length, n0 + 2, '2nd try: one more message');
    assert.equal((await tryAt(5.5)).today, 2, 'within 60 s: same try');
    assert.equal(toPartner().length, n0 + 2, 'same try: no message');
    // A try sent late (offline queue) counts, but sends nothing.
    now = Date.UTC(2026, 10, 7, 9, 0) + 200 * 60_000;
    await call('./server/account/_event.js', { ...acct, rule: 'Install guard', day: day(), at: now - 20 * 60_000 });
    assert.equal(toPartner().length, n0 + 2, 'late try: no message');
    now = Date.UTC(2026, 10, 7, 9, 0) + 220 * 60_000;
    await call('./server/account/_event.js', { ...acct, rule: 'Adult content', site: 'https://trello.com/c/x/1-card', day: day(), at: now });
    assert.equal(toPartner().length, n0 + 3);
    assert.match(toPartner().at(-1).text, /• Adult content: 3, on trello\.com\n/, 'the site, host only');
    assert.match(toPartner().at(-1).text, /4 times today:\n• Adult content: 3, on trello\.com\n• Install guard \(installing an app\): 1/);
    // Next day (UTC+0 user): the count starts again.
    assert.equal((await tryAt(24 * 60)).today, 1);
    assert.equal(toPartner().length, n0 + 4, '1st try of the new day');
    // Forged tries (`at` 61 s apart, all sent now): counted, but at most DAILY.maxPerHour messages an hour.
    const { DAILY } = await import('./server/account/_event.js');
    const n1 = toPartner().length;
    for (let i = 1; i <= DAILY.maxPerHour + 5; i++) await call('./server/account/_event.js', { ...acct, rule: 'Adult content', day: day(), at: now - (i % 2) * 61_000 });
    assert.equal(toPartner().length, n1 + DAILY.maxPerHour - 1, 'capped per hour (the try above used one)');
    // A day that can't be today anywhere is not counted (stale or forged).
    assert.equal((await call('./server/account/_event.js', { ...acct, rule: 'x', day: '2020-01-01', at: now }))[1].today, 0);
    // "Clean for": the newest try from any device; an older try sent late (iPhone queue) doesn't move it back.
    const newest = now;
    await call('./server/account/_event.js', { ...acct, rule: 'Screen Time', day: day(), at: newest - 3_600_000 });
    assert.equal((await call('./server/account/_event.js', { ...acct, last: true }))[1].lastTry, newest);
  } finally {
    Date.now = realNow;
  }
});

test('tamper: partner alerted at once, once per type per hour; silent phone alerted after a day', async () => {
  const [, { nonce }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: '+37065555555' });
  const [, { token }] = await call('./server/partner/verify.js', { nonce, code: sent.at(-1).text.match(/\d{6}/)[0] });
  const [, acct] = await call('./server/account/_create.js', {}, { 'x-forwarded-for': '10.0.0.10' });
  await call('./server/policy/put.js', { ...acct, policy: (await call('./server/policy/get.js', acct))[1].policy, partnerToken: token });
  const toPartner = () => sent.filter((m) => m.chatId.startsWith('37065555555'));

  const n0 = toPartner().length;
  const ev = (type, detail = 'evil.com <a>') => call('./server/account/_event.js', { ...acct, tamper: { type, detail, at: Date.now() } });
  assert.equal((await ev('admin_off'))[0], 200);
  assert.equal(toPartner().length, n0 + 1);
  assert.match(toPartner().at(-1).text, /uninstall protection/);
  assert.ok(!toPartner().at(-1).text.includes('evil'), 'device detail never sent');
  await ev('admin_off');
  assert.equal(toPartner().length, n0 + 1, 'one alert per type per hour');
  await ev('blocker_off');
  assert.equal(toPartner().length, n0 + 2);
  assert.equal((await ev('made_up'))[0], 400);

  // Heartbeats: fresh = quiet; silent > 24h = one alert; back = one message.
  process.env.CRON_SECRET = 'cron';
  const { default: digest } = await import('./server/account/_digest.js');
  const cron = () => digest({ headers: { authorization: 'Bearer cron' }, query: { check: 'heartbeats' } }, { status: () => ({ json: () => {} }) });
  await call('./server/account/_event.js', { ...acct, beat: true });
  await cron();
  assert.equal(toPartner().length, n0 + 2);
  await kv('SET', `hb:${acct.id}`, String(Date.now() - 25 * 3600_000));
  await cron();
  assert.equal(toPartner().length, n0 + 3);
  assert.match(toPartner().at(-1).text, /not checked in with Nikao for over a day/);
  await cron();
  assert.equal(toPartner().length, n0 + 3, 'one silent alert until it comes back');
  await call('./server/account/_event.js', { ...acct, beat: true });
  assert.match(toPartner().at(-1).text, /back in touch/);

  // A computer has its own heartbeat: the phone checking in doesn't hide it.
  const pc = { ...acct, device: 'mac-0123456789' };
  await call('./server/account/_event.js', { ...pc, beat: true });
  await kv('SET', `hb:${acct.id}:${pc.device}`, String(Date.now() - 25 * 3600_000));
  await call('./server/account/_event.js', { ...acct, beat: true });
  const n1 = toPartner().length;
  await cron();
  assert.equal(toPartner().length, n1 + 1);
  assert.match(toPartner().at(-1).text, /computer has not checked in/);
  await call('./server/account/_event.js', { ...pc, beat: true });
  assert.match(toPartner().at(-1).text, /computer is back in touch/);

  // Uninstall: needs the partner's code for exactly that; then the computer is no longer watched.
  const E = './server/account/_event.js';
  const ask = async (reasons) => (await call('./server/policy/unlock.js', { ...acct, reasons }))[1].nonce;
  const other = await ask(['Remove a block']);
  const code = () => sent.at(-1).text.match(/code: (\d{6})/)[1];
  assert.match((await call(E, { ...pc, uninstall: { nonce: other, code: code() } }))[1].error, /different change/);
  assert.match((await call(E, { ...acct, uninstall: { nonce: other, code: '1' } }))[1].error, /Unknown computer/, 'never the phone heartbeat');
  assert.ok((await kv('SMEMBERS', 'hb')).includes(acct.id));
  const un = await ask(['Uninstall Nikao from a computer']);
  const good = code();
  assert.equal((await call(E, { ...pc, uninstall: { nonce: un } }))[0], 400, 'no code, no approval');
  assert.match((await call(E, { ...pc, uninstall: { nonce: un, code: '000000' } }))[1].error, /doesn't match/);
  const [st, body] = await call(E, { ...pc, uninstall: { nonce: un, code: good } });
  assert.equal(st, 200, JSON.stringify(body));
  assert.match(toPartner().at(-1).text, /uninstalling Nikao from their computer with your code/);
  assert.match((await call(E, { ...pc, uninstall: { nonce: un, code: good } }))[1].error, /expired/, 'a code works once');
  assert.ok(!(await kv('SMEMBERS', 'hb')).includes(`${acct.id}:${pc.device}`), 'removed computer is not watched');

  // At most 10 computers per account.
  for (let i = 0; i < 10; i++) assert.equal((await call(E, { ...acct, beat: true, device: `box-${i}-0000000` }))[0], 200);
  assert.equal((await call(E, { ...acct, beat: true, device: 'box-x-0000000' }))[0], 429);
});

test('admin: only with the password; exception request → admin → partner code → allow entry', async () => {
  const A = './server/account/_admin.js';
  process.env.ADMIN_PASSWORD = 'a-test-password';
  assert.equal((await call(A, { op: 'login', password: 'wrong-password' }))[0], 403);
  assert.equal((await call(A, { op: 'login' }))[0], 403);
  const pass = (await call(A, { op: 'login', password: 'a-test-password' }))[1].token;
  const [, other] = await call('./server/account/_google.js', { idToken: 'good:other@example.com' });
  const [, user] = await call('./server/account/_google.js', { idToken: 'good:user@example.com' });
  const me = { id: user.id, key: user.key };

  // No token, no admin action: a valid account, a made-up token and an old token are all refused.
  assert.equal((await call(A, { admin: `${Date.now() + 9e6}.AAAA` }))[0], 403);
  assert.equal((await call(A, { admin: pass.replace(/^\d+/, (e) => String(Number(e) + 1)) }))[0], 403, 'a changed expiry breaks the signature');
  for (const op of ['list', 'decide', 'global', 'users', 'whatsapp', 'whatsapp-start', 'whatsapp-restart', 'whatsapp-test']) {
    const [s, body] = await call('./server/account/_admin.js', { ...me, op, reqId: 'x', approve: true, global: { allow: ['evil.com'] } });
    assert.equal(s, 403, op);
    assert.match(body.error, /Admins only/);
  }
  // The admin sees every account: what it manages, with no key and no full account id.
  const boss = { admin: pass };
  const [, { users }] = await call('./server/account/_admin.js', { ...boss, op: 'users' });
  const row = users.find((u) => u.email === 'user@example.com');
  assert.deepEqual([row.id, row.hasPartner, row.blocks], [user.id.slice(0, 6), false, 0]);
  assert.ok(!JSON.stringify(users).includes(user.key) && !JSON.stringify(users).includes(user.id));
  assert.equal((await call('./server/account/_admin.js', { ...boss, op: 'whatsapp-test', phone: '123' }))[0], 400);
  // Allowed sites can't be self-added through a policy save.
  const p0 = (await call('./server/policy/get.js', me))[1].policy;
  assert.equal((await call('./server/policy/put.js', { ...me, policy: { ...p0, allow: ['reddit.com'] } }))[0], 403);
  assert.equal((await call('./server/policy/put.js', { ...me, policy: { ...p0, allowKeywords: ['sussex'] } }))[0], 403);

  // The user's partner.
  const [, { nonce: pn }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: '+37065555555' });
  const [, { token }] = await call('./server/partner/verify.js', { nonce: pn, code: sent.at(-1).text.match(/\d{6}/)[0] });
  assert.equal((await call('./server/policy/put.js', { ...me, policy: p0, partnerToken: token }))[0], 200);

  // Request → bad input refused → goes straight to the partner (code), listed for the admin too.
  assert.equal((await call('./server/account/_exception.js', { ...me, op: 'create', kind: 'domain', value: 'not a site', reason: 'work' }))[0], 400);
  const before = sent.length;
  const [s1, { request }] = await call('./server/account/_exception.js', { ...me, op: 'create', kind: 'domain', value: 'https://www.Docs.Example.org/x', reason: 'Work documents' });
  assert.equal(s1, 200);
  assert.equal(request.value, 'docs.example.org');
  assert.equal(request.status, 'approved', 'no admin gate: the partner decides');
  assert.equal(request.codeSent, true);
  assert.equal(sent.length, before + 1);
  assert.match(sent.at(-1).text, /stop blocking the site docs\.example\.org/);
  const code = sent.at(-1).text.match(/\d{6}/)[0];
  const [, kw] = await call('./server/account/_exception.js', { ...me, op: 'create', kind: 'keyword', value: 'Sussex', reason: 'I live there' });
  const [, mine] = await call('./server/account/_exception.js', me);
  assert.equal(mine.requests.length, 2);
  assert.equal(mine.hasPartner, true);

  const asAdmin = { admin: pass };
  const [, panel] = await call('./server/account/_admin.js', asAdmin);
  assert.deepEqual(panel.requests.map((r) => r.value).sort(), ['docs.example.org', 'sussex']);
  assert.ok(!JSON.stringify(panel).includes('"code"'));

  // The admin may still say no before it applies (an optional tool, not a gate).
  assert.equal((await call('./server/account/_admin.js', { ...asAdmin, op: 'decide', reqId: kw.request.id, approve: false, note: 'Too broad' }))[1].request.status, 'denied');
  assert.equal((await call('./server/account/_exception.js', { ...me, op: 'apply', reqId: kw.request.id, code: '123456' }))[0], 409);
  assert.equal((await call('./server/account/_admin.js', { ...asAdmin, op: 'decide', reqId: request.id, approve: true }))[0], 409);

  // Wrong code refused; right code adds the allow entry.
  assert.equal((await call('./server/account/_exception.js', { ...me, op: 'apply', reqId: request.id, code: code === '111111' ? '222222' : '111111' }))[0], 400);
  const [s2, done] = await call('./server/account/_exception.js', { ...me, op: 'apply', reqId: request.id, code });
  assert.equal(s2, 200);
  assert.equal(done.request.status, 'applied');
  assert.ok((await call('./server/policy/get.js', me))[1].policy.allow.includes('docs.example.org'));
  assert.equal((await call('./server/account/_exception.js', { ...me, op: 'apply', reqId: request.id, code }))[0], 409, 'used once');
  // Another user can't touch this request.
  assert.equal((await call('./server/account/_exception.js', { id: other.id, key: other.key, op: 'apply', reqId: request.id, code }))[0], 404);

  // Global lists: cleaned, saved, served in the catalog and used by the DNS filter.
  // The admin sees blocks only as counts, and can add blocks but never remove one.
  const [, g] = await call('./server/account/_admin.js', { ...asAdmin, op: 'global', global: { allow: ['ok.example.com', 'bad input'], allowKeywords: [], block: ['blockme.example'], blockKeywords: ['xyzword'] } });
  assert.deepEqual(g.global, { allow: ['ok.example.com'], allowKeywords: [], blocks: { block: 1, blockKeywords: 1, blockApps: 0 } });
  const [, g2] = await call('./server/account/_admin.js', { ...asAdmin, op: 'global', global: { block: [], blockKeywords: [] } });
  assert.deepEqual(g2.global.blocks, { block: 1, blockKeywords: 1, blockApps: 0 }, 'an empty list removes nothing');
  assert.deepEqual(g2.global.allow, ['ok.example.com'], 'a missing allow list stays as it was');
  const [, listed] = await call('./server/account/_admin.js', { ...asAdmin, op: 'list' });
  assert.ok(!JSON.stringify(listed).includes('blockme.example') && !JSON.stringify(listed).includes('xyzword'), 'blocks are never shown to the admin');
  const { default: catalog } = await import('./server/catalog.js');
  let out;
  await catalog({}, { setHeader() {}, status: (s) => ({ json: (j) => (out = [s, j]) }) });
  assert.deepEqual(out[1].GLOBAL.block, ['blockme.example']);
  const { compiledFor } = await import('./server/_policy.js');
  const { matchDomain } = await import('../shared/engine.js');
  assert.equal(matchDomain(await compiledFor(me.id), 'blockme.example').name, 'Nikao list');
  // Past the cache time with nothing changed: the same compiled policy (no new compile). A change: a new one.
  const c1 = await compiledFor(me.id);
  const now = Date.now;
  Date.now = () => now() + 31_000;
  assert.equal(await compiledFor(me.id), c1);
  await call('./server/account/_admin.js', { ...asAdmin, op: 'global', global: { allow: [] } });
  Date.now = () => now() + 62_000;
  assert.notEqual(await compiledFor(me.id), c1);
  Date.now = now;
  // 5 tries in 15 minutes from one address: then even the right password waits.
  const from = { 'x-forwarded-for': '9.9.9.9' };
  for (let i = 0; i < 5; i++) await call(A, { op: 'login', password: 'guess-number-' + i }, from);
  assert.equal((await call(A, { op: 'login', password: 'a-test-password' }, from))[0], 429);
  process.env.ADMIN_PASSWORD = 'another-password';
  assert.equal((await call(A, asAdmin))[0], 403, 'a new password ends the old token');
  process.env.ADMIN_PASSWORD = 'short';
  assert.equal((await call(A, { op: 'login', password: 'short' }))[0], 403, 'a short password is refused');
  delete process.env.ADMIN_PASSWORD;
  assert.equal((await call(A, { op: 'login', password: '' }))[0], 403, 'no ADMIN_PASSWORD = no admin');
});

// ---- partner in the app: invite, home view, approvals, alarm

/** A Google user with a WhatsApp partner, and their partner's own Google account. */
async function pair(phone, ip) {
  const [, { nonce }] = await call('./server/partner/start.js', { userName: 'Ade', partnerName: 'Tolu', partnerPhone: phone }, { 'x-forwarded-for': ip });
  const [, { token }] = await call('./server/partner/verify.js', { nonce, code: sent.at(-1).text.match(/\d{6}/)[0] });
  const [, u] = await call('./server/account/_google.js', { idToken: `good:user-${phone}@example.com` }, { 'x-forwarded-for': ip });
  const me = { id: u.id, key: u.key };
  const bound = await call('./server/policy/put.js', { ...me, policy: { ...(await call('./server/policy/get.js', me))[1].policy, categories: { adult: true, gambling: true } }, partnerToken: token });
  assert.equal(bound[0], 200, JSON.stringify(bound));
  await call('./server/account/_settings.js', { ...me, settings: { name: 'Ade', partnerName: 'Tolu', partnerPhone: phone, phone: '+37060000001' } });
  const [, p] = await call('./server/account/_google.js', { idToken: `good:partner-${phone}@example.com` }, { 'x-forwarded-for': ip });
  return { me, partner: { id: p.id, key: p.key } };
}
const P = './server/account/_partner.js';

test('invite: WhatsApped to the linked partner, one use, Google partner only, one partner for now', async () => {
  const { me, partner } = await pair('+37068000001', '10.1.0.1');
  const before = sent.length;
  assert.deepEqual((await call(P, { ...me, op: 'invite' }))[1], { sent: true });
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1).chatId, '37068000001@c.us', 'only to the verified partner number');
  const invite = sent.at(-1).text.match(/invite=([\w-]+)/)[1];
  assert.match(sent.at(-1).text, /nikao:\/\/partner\?invite=/);

  assert.equal((await call(P, { ...me, op: 'accept', invite }))[0], 400, 'not your own partner');
  const [, plain] = await call('./server/account/_create.js', {}, { 'x-forwarded-for': '10.1.0.2' });
  assert.equal((await call(P, { ...plain, op: 'accept', invite }))[0], 403, 'needs Google sign-in');
  const [s, ok] = await call(P, { ...partner, op: 'accept', invite });
  assert.equal(s, 200);
  assert.deepEqual(ok.user, { id: me.id, name: 'Your friend' });
  assert.equal((await call(P, { ...partner, op: 'accept', invite }))[0], 400, 'one use');
  assert.equal(JSON.parse(await kv('GET', `acct:${me.id}`)).partners.length, 1, 'stored as a list');
  assert.equal((await call(P, { ...me, op: 'invite' }))[0], 409, 'one partner for now');
  assert.equal((await call('./server/account/_google.js', { idToken: 'good:partner-+37068000001@example.com' }))[1].watching, 1);
  // No WhatsApp partner: no invite (stops a second account of your own).
  const [, lone] = await call('./server/account/_google.js', { idToken: 'good:lone@example.com' });
  assert.equal((await call(P, { id: lone.id, key: lone.key, op: 'invite' }))[0], 400);
  // A stranger can't read or act for this user.
  assert.equal((await call(P, { ...plain, op: 'ack', user: me.id }))[0], 404);
  assert.deepEqual((await call(P, { ...plain, op: 'home' }))[1].people, []);
});

test('partner view: tries today and this week, alerts with rule names only, approvals in the app', async () => {
  const { me, partner } = await pair('+37068000002', '10.1.0.3');
  await call(P, { ...me, op: 'invite' });
  await call(P, { ...partner, op: 'accept', invite: sent.at(-1).text.match(/invite=([\w-]+)/)[1] });
  const day = new Date().toISOString().slice(0, 10);
  await call('./server/account/_event.js', { ...me, rule: 'Adult content', what: 'secret-site.com', day, at: Date.now() - 120_000 });
  await call('./server/account/_event.js', { ...me, rule: 'Gambling', what: 'secret-bet.com', day, at: Date.now() });

  // A loosening request and an exception request wait for the partner.
  const looser = { ...(await call('./server/policy/get.js', me))[1].policy, categories: { adult: true, gambling: false } };
  const [, { nonce }] = await call('./server/policy/unlock.js', { ...me, reasons: ['Turn off Gambling'] });
  await call('./server/account/_exception.js', { ...me, op: 'create', kind: 'domain', value: 'docs.example.net', reason: 'Work' });
  const [s, { people }] = await call(P, { ...partner, op: 'home', day });
  assert.equal(s, 200);
  const h = people[0];
  assert.deepEqual([h.name, h.phone, h.today, h.week], ['Your friend', '+37060000001', 2, 2]);
  assert.deepEqual(h.alerts.filter((x) => x.kind === 'try').map((x) => x.text), ['Gambling', 'Adult content']);
  assert.ok(!JSON.stringify(h).includes('secret'), 'never a site');
  assert.deepEqual(h.pending.map((x) => x.kind).sort(), ['exception', 'unlock']);

  // Not approved yet: the user can't apply it without a code.
  assert.match((await call('./server/policy/put.js', { ...me, policy: looser, proof: { nonce } }))[1].error, /not approved/);
  assert.equal((await call(P, { ...partner, op: 'decide', user: me.id, kind: 'unlock', ref: nonce, approve: true }))[0], 200);
  assert.equal((await call('./server/policy/put.js', { ...me, policy: looser, proof: { nonce } }))[1].status, 'applied', 'approved in the app');

  const ex = h.pending.find((x) => x.kind === 'exception');
  await call(P, { ...partner, op: 'decide', user: me.id, kind: 'exception', ref: ex.ref, approve: true });
  assert.ok((await call('./server/policy/get.js', me))[1].policy.allow.includes('docs.example.net'));
  assert.deepEqual((await call(P, { ...partner, op: 'home', day }))[1].people[0].pending, []);

  // Declined: the user hears "no".
  const [, { nonce: n2 }] = await call('./server/policy/unlock.js', { ...me, reasons: ['Turn off Dating'] });
  await call(P, { ...partner, op: 'decide', user: me.id, kind: 'unlock', ref: n2, approve: false });
  assert.match((await call('./server/policy/put.js', { ...me, policy: looser, proof: { nonce: n2, code: '123456' } }))[1].error, /said no/);

  // The partner gives access without a request; core protection still can't be loosened.
  assert.equal((await call(P, { ...partner, op: 'allow', user: me.id, kind: 'keyword', value: 'Sussex' }))[1].value, 'sussex');
  assert.ok((await call('./server/policy/get.js', me))[1].policy.allowKeywords.includes('sussex'));
  assert.equal((await call(P, { ...partner, op: 'allow', user: me.id, kind: 'domain', value: 'nonsense' }))[0], 400);
});

test('push tokens: saved per partner device, bad ones refused', async () => {
  const [, p] = await call('./server/account/_google.js', { idToken: 'good:pushy@example.com' });
  const acct = { id: p.id, key: p.key };
  assert.equal((await call(P, { ...acct, op: 'push', pushToken: 'not-a-token' }))[0], 400);
  assert.equal((await call(P, { ...acct, op: 'push', pushToken: 'ExponentPushToken[abcdefghij123]' }))[0], 200);
  assert.deepEqual(await kv('SMEMBERS', `push:${p.id}`), ['ExponentPushToken[abcdefghij123]']);
  await call(P, { ...acct, op: 'push', pushToken: 'ExponentPushToken[abcdefghij123]', remove: true });
  assert.deepEqual(await kv('SMEMBERS', `push:${p.id}`), []);
});

test('call alarm: loud push to the partner on a try, at most once per 3 h, repeats every 60 s until "I\'m calling now", at most 10', async () => {
  process.env.QSTASH_TOKEN = 'q';
  const { me, partner } = await pair('+37068000003', '10.1.0.4');
  await call(P, { ...me, op: 'invite' });
  await call(P, { ...partner, op: 'accept', invite: sent.at(-1).text.match(/invite=([\w-]+)/)[1] });
  await call(P, { ...partner, op: 'push', pushToken: 'ExponentPushToken[partnerphone01]' });
  const day = new Date().toISOString().slice(0, 10);
  const p0 = pushes.length;
  for (let i = 0; i < 3; i++) await call('./server/account/_event.js', { ...me, rule: 'Adult content', day, at: Date.now() - (3 - i) * 120_000 });
  const ring = pushes.slice(p0).filter((m) => m.data?.kind === 'alarm');
  assert.equal(ring.length, 1);
  assert.deepEqual([ring[0].to, ring[0].channelId, ring[0].priority, ring[0].sound], ['ExponentPushToken[partnerphone01]', 'alarm', 'high', 'alarm.wav']);
  assert.match(ring[0].title, /Call Your friend now/);
  assert.match(repeats.at(-1).url, /^https:\/\/qstash\.upstash\.io\/v2\/publish\/https:\/\/.+\/api\/account\/alarm$/);
  assert.equal((await call(P, { ...partner, op: 'home', day }))[1].people[0].alarm.n, 1, 'rang on the 1st try; the 2nd and 3rd within 3 h did not ring again');

  const { repeatAlarm } = await import(P);
  const tick = async (body = repeats.at(-1).body) => {
    let out;
    await repeatAlarm({ method: 'POST', body, headers: {} }, { status: (s) => ({ json: (j) => (out = [s, j]) }) });
    return out[1];
  };
  assert.deepEqual(await tick({ ...repeats.at(-1).body, nonce: 'forged' }), { done: true }, 'forged callback does nothing');
  assert.equal((await tick()).sent, 2);
  assert.equal((await tick()).sent, 3);
  const pushed = pushes.length;
  assert.equal((await call(P, { ...partner, op: 'ack', user: me.id }))[0], 200);
  assert.deepEqual(await tick(), { done: true }, 'ack stops the repeats');
  assert.equal(pushes.length, pushed);
  assert.equal((await call(P, { ...partner, op: 'home', day }))[1].people[0].alarm, null);

  // Without an ack it stops after 10.
  const s = JSON.parse(await kv('GET', `alarm:${me.id}`));
  await kv('SET', `alarm:${me.id}`, JSON.stringify({ ...s, acked: undefined, sent: 9 }));
  assert.equal((await tick()).sent, 10);
  assert.deepEqual(await tick(), { done: true });
  delete process.env.QSTASH_TOKEN;
});

test('no partner: exceptions are self-approved with the sentence, wait 24 h, one at a time, logged', async () => {
  const { SELF_SENTENCE } = await import('../shared/engine.js');
  const [, u] = await call('./server/account/_google.js', { idToken: 'good:alone@example.com' });
  const me = { id: u.id, key: u.key };
  const ask = (value, sentence) => call('./server/account/_exception.js', { ...me, op: 'create', kind: 'domain', value, reason: 'Work', sentence });
  const [s0, e0] = await ask('docs.alone.org');
  assert.equal(s0, 400);
  assert.equal(e0.sentence, SELF_SENTENCE);
  const [s1, r1] = await ask('docs.alone.org', SELF_SENTENCE);
  assert.equal(s1, 200);
  assert.equal(r1.request.status, 'self-pending');
  const p = (await call('./server/policy/get.js', me))[1].policy;
  assert.ok(!p.allow.includes('docs.alone.org'), 'not yet');
  assert.ok(p.pending.self);
  assert.equal((await ask('other.alone.org', SELF_SENTENCE))[0], 409, 'one at a time');
  const [, list] = await call('./server/account/_exception.js', me);
  assert.equal(list.hasPartner, false);
  assert.match(list.selfLog[0].reasons[0], /docs\.alone\.org/);
  const realNow = Date.now;
  Date.now = () => realNow() + 24 * 3600_000 + 1000;
  try {
    assert.ok((await call('./server/policy/get.js', me))[1].policy.allow.includes('docs.alone.org'), 'applies after 24 h');
    assert.equal((await call('./server/account/_exception.js', me))[1].requests[0].status, 'applied');
  } finally {
    Date.now = realNow;
  }
});

test('block suggestions: distinct accounts, no ids stored, built-ins skipped, rate limit, admin promote and dismiss', async () => {
  process.env.ADMIN_PASSWORD = 'a-test-password';
  const S = './server/account/_suggest.js';
  const users = [];
  for (const n of [1, 2, 3]) {
    const [, u] = await call('./server/account/_google.js', { idToken: `good:sugg${n}@example.com` });
    users.push({ id: u.id, key: u.key });
  }
  const asBoss = { admin: (await call('./server/account/_admin.js', { op: 'login', password: 'a-test-password' }, { 'x-forwarded-for': '8.8.8.8' }))[1].token };
  const items = [
    { type: 'site', value: 'https://www.TrapSite.example/' },
    { type: 'site', value: 'pornhub.com' }, // built-in: skipped
    { type: 'site', value: '*.x.com/*nsfw*' }, // pattern: stays personal
    { type: 'keyword', value: 'Trapword' },
    { type: 'app', value: 'com.trap.app' },
    { type: 'app', value: 'not an app' },
  ];
  assert.equal((await call(S, { ...users[0], op: 'suggest', items }))[1].added, 3);
  assert.equal((await call(S, { ...users[0], op: 'suggest', items }))[1].added, 0, 'same account counts once');
  await call(S, { ...users[1], op: 'suggest', items: items.slice(0, 1) });
  assert.equal((await call(S, { id: users[2].id, key: 'wrong', op: 'suggest', items }))[0], 401);

  // No account id (or its plain hash) is stored anywhere under sugg:*.
  const { hashKey } = await import('./server/_lib.js');
  const dump = await dumpAll((k) => k.startsWith('sugg:') && !k.startsWith('sugg:rl:'));
  for (const u of users) assert.ok(!dump.includes(u.id) && !dump.includes(hashKey(u.id)));

  // Admin only.
  for (const op of ['suggestions', 'promote', 'dismiss']) assert.equal((await call(S, { ...users[0], op, item: 'site:trapsite.example' }))[0], 403);
  const [, list] = await call(S, { ...asBoss, op: 'suggestions' });
  assert.deepEqual(list.suggestions.map((x) => [x.type, x.value, x.count]), [['site', 'trapsite.example', 2], ['keyword', 'trapword', 1], ['app', 'com.trap.app', 1]].sort((a, b) => b[2] - a[2]));
  assert.ok(list.suggestions[0].firstSeen > 0);

  // Promote → global block lists (served in the catalog); dismiss → hidden, never counted again.
  const [, p1] = await call(S, { ...asBoss, op: 'promote', item: 'site:trapsite.example' });
  const { getGlobal } = await import('./server/_global.js');
  assert.ok(p1.global.blocks.block >= 1 && !JSON.stringify(p1).includes('trapsite.example'), 'promote answers with counts only');
  assert.ok((await getGlobal()).block.includes('trapsite.example'));
  await call(S, { ...asBoss, op: 'promote', item: 'app:com.trap.app' });
  assert.ok((await getGlobal()).blockApps.includes('com.trap.app'));
  const { compiledFor } = await import('./server/_policy.js');
  const { matchApp, matchDomain } = await import('../shared/engine.js');
  const c = await compiledFor(users[0].id);
  assert.equal(matchDomain(c, 'trapsite.example').name, 'Nikao list');
  assert.equal(matchApp(c, 'com.trap.app').name, 'Nikao list');
  assert.equal((await call(S, { ...asBoss, op: 'dismiss', item: 'keyword:trapword' }))[0], 200);
  assert.equal((await call(S, { ...asBoss, op: 'promote', item: 'bogus:x' }))[0], 400);
  assert.equal((await call(S, { ...users[2], op: 'suggest', items }))[1].added, 0, 'promoted and dismissed items are not counted again');
  assert.deepEqual((await call(S, { ...asBoss, op: 'suggestions' }))[1].suggestions, []);

  // Rate limit: 20 calls a day per account.
  for (let i = 0; i < 18; i++) await call(S, { ...users[2], op: 'suggest', items: [] });
  assert.equal((await call(S, { ...users[2], op: 'suggest', items: [] }))[0], 200);
  assert.equal((await call(S, { ...users[2], op: 'suggest', items: [] }))[0], 429);

  await call('./server/account/_admin.js', { ...asBoss, op: 'global', global: {} });
  delete process.env.ADMIN_PASSWORD;
});

test('OpenWA session by name: made once on the first send, then reused', async () => {
  assert.deepEqual(waSessions, [{ name: 'nikao' }]);
});
