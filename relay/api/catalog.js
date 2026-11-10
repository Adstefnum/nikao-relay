import { CATALOG } from '../../shared/engine.js';
import { syncGlobal } from './_global.js';

// The block catalog every device downloads (categories, keywords, apps, browser ids,
// install guard, Android screen words). Deploying the relay with a new
// shared/lists.js updates all devices without an app release. GLOBAL carries the
// admin's global allows and blocks from redis (devices replace it as a whole).
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.status(200).json(await syncGlobal().catch(() => CATALOG)); // redis down: lists without the global extras
}
