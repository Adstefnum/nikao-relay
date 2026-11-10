import { settle } from '../../../shared/engine.js';
import { account, route, saveAccount } from '../_lib.js';

export default route(async ({ id, key }) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account. Link this device again.' }];
  const settled = settle(a.policy);
  if (settled !== a.policy) await saveAccount(id, { ...a, policy: settled }); // a delayed change came due
  return [200, { policy: settled, hasPartner: !!a.partner }];
});
