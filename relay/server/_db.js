import { MongoClient } from 'mongodb';

// The relay's database: MongoDB (MONGODB_URI; the database name is the one in the URI).
//
// - `accounts`: one document per account, { _id: <account id>, keyHash, email, google, policy, partner, … }.
//   Real documents, so the admin can query them.
// - `kv`: everything short-lived or small (codes, rate limits, sets, lists, counters), one document a key:
//   { _id: <key>, v: <value>, exp?: <Date> }. A TTL index removes a document after `exp`.
//
// `kv(command, key, …)` takes the small set of commands the handlers were written with (GET, SET, SADD, …),
// so the lock logic reads the same as before the move from Redis. Keys "acct:<id>" go to `accounts`.
// ponytail: a key family that needs queries of its own (exception requests, say) gets its own collection then.

let ready; // one client per server instance (and per `next dev` reload)
const connect = () =>
  (globalThis.__nikaoDb ??= (async () => {
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
    const client = await new MongoClient(process.env.MONGODB_URI).connect();
    const db = client.db();
    await db.collection('kv').createIndex({ exp: 1 }, { expireAfterSeconds: 0 });
    await db.collection('accounts').createIndex({ email: 1 });
    await db.collection('accounts').createIndex({ created: -1 });
    return { client, db };
  })());

export const accounts = async () => (await connect()).db.collection('accounts');
const store = async () => (await connect()).db.collection('kv');
/** Closes the connection (tests and scripts; a server keeps it open). */
export async function closeDb() {
  const c = await globalThis.__nikaoDb?.catch(() => null);
  globalThis.__nikaoDb = undefined;
  await c?.client.close();
}

// MongoDB reads "." in an update path as nesting and refuses a leading "$": hash fields and sorted-set
// members (a rule name, "site:example.com") are stored under an escaped name.
const enc = (f) => String(f).replace(/[.$]/g, (c) => (c === '.' ? '．' : '＄'));
const dec = (f) => f.replace(/[．＄]/g, (c) => (c === '．' ? '.' : '$'));
const range = (list, from, to) => list.slice(from, to < 0 ? list.length + to + 1 : to + 1);

async function acct(cmd, id, value) {
  const c = await accounts();
  if (cmd === 'GET') {
    const doc = await c.findOne({ _id: id });
    if (!doc) return null;
    const { _id, ...a } = doc;
    return JSON.stringify(a);
  }
  if (cmd === 'SET') return await c.replaceOne({ _id: id }, JSON.parse(value), { upsert: true }), 'OK';
  if (cmd === 'EXISTS') return await c.countDocuments({ _id: id }, { limit: 1 });
  if (cmd === 'DEL') return (await c.deleteOne({ _id: id })).deletedCount;
  throw new Error(`kv: ${cmd} is not supported on an account`);
}

export async function kv(cmd, key, ...args) {
  if (key.startsWith('acct:')) return acct(cmd, key.slice(5), args[0]);
  const c = await store();
  // The TTL index runs about once a minute: a document past its time must not count until then.
  await c.deleteOne({ _id: key, exp: { $lte: new Date(Date.now()) } });
  const [a, b] = args;
  const up = { upsert: true };
  switch (cmd) {
    case 'GET': {
      const v = (await c.findOne({ _id: key }))?.v ?? null;
      return typeof v === 'number' ? String(v) : v;
    }
    case 'SET': {
      const opts = args.slice(1);
      const ex = opts.indexOf('EX');
      const doc = { v: a, ...(ex >= 0 ? { exp: new Date(Date.now() + Number(opts[ex + 1]) * 1000) } : {}) };
      if (!opts.includes('NX')) return await c.replaceOne({ _id: key }, doc, up), 'OK';
      // NX: only the first writer wins; a duplicate key means someone was first.
      return c.insertOne({ _id: key, ...doc }).then(() => 'OK', (e) => (e.code === 11000 ? null : Promise.reject(e)));
    }
    case 'DEL': return (await c.deleteOne({ _id: key })).deletedCount;
    case 'EXISTS': return c.countDocuments({ _id: key }, { limit: 1 });
    case 'EXPIRE': return (await c.updateOne({ _id: key }, { $set: { exp: new Date(Date.now() + Number(a) * 1000) } })).matchedCount;
    case 'INCR': return (await c.findOneAndUpdate({ _id: key }, { $inc: { v: 1 } }, { ...up, returnDocument: 'after' })).v;
    case 'SADD': { const r = await c.updateOne({ _id: key }, { $addToSet: { v: a } }, up); return r.modifiedCount || r.upsertedCount ? 1 : 0; }
    case 'SREM': return (await c.updateOne({ _id: key }, { $pull: { v: a } })).modifiedCount;
    case 'SMEMBERS': return (await c.findOne({ _id: key }))?.v ?? [];
    case 'SISMEMBER': return c.countDocuments({ _id: key, v: a }, { limit: 1 });
    case 'LPUSH': return (await c.findOneAndUpdate({ _id: key }, { $push: { v: { $each: [a], $position: 0 } } }, { ...up, returnDocument: 'after' })).v.length;
    case 'LRANGE': return range((await c.findOne({ _id: key }))?.v ?? [], a, b);
    case 'LTRIM': {
      const doc = await c.findOne({ _id: key });
      if (doc) await c.updateOne({ _id: key }, { $set: { v: range(doc.v, a, b) } });
      return 'OK';
    }
    case 'HINCRBY': return (await c.findOneAndUpdate({ _id: key }, { $inc: { [`v.${enc(a)}`]: Number(b) } }, { ...up, returnDocument: 'after' })).v[enc(a)];
    // As Redis answers: field, value, field, value, …
    case 'HGETALL': return Object.entries((await c.findOne({ _id: key }))?.v ?? {}).flatMap(([f, n]) => [dec(f), String(n)]);
    case 'ZINCRBY': return (await c.findOneAndUpdate({ _id: key }, { $inc: { [`v.${enc(b)}`]: Number(a) } }, { ...up, returnDocument: 'after' })).v[enc(b)];
    case 'ZREM': return (await c.updateOne({ _id: key }, { $unset: { [`v.${enc(a)}`]: '' } })).modifiedCount;
    // Highest score first, with scores: member, score, member, score, …
    case 'ZREVRANGE': return range(Object.entries((await c.findOne({ _id: key }))?.v ?? {}).sort((x, y) => y[1] - x[1]), a, b).flatMap(([m, n]) => [dec(m), String(n)]);
  }
  throw new Error(`kv: unknown command ${cmd}`);
}
