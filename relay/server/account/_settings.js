import { account, route, saveAccount, validPhone } from '../_lib.js';

// Onboarding answers, kept on the account so a new device skips straight to its
// own permissions. The voice note stays on the phone that recorded it.
// phone: the user's own number, for the partner view's Call button. goals: onboarding's "What do you want to overcome?".
// No names: accounts stay anonymous.
const FIELDS = { partnerPhone: 'string', token: 'string', confessionIds: 'object', cooldownMin: 'number', phone: 'string', goals: 'object', goalOther: 'string' };
const GOALS = ['porn', 'social', 'shopping', 'video', 'gaming', 'gambling', 'other'];

export default route(async ({ id, key, settings }) => {
  const a = await account(id, key);
  if (!a) return [401, { error: 'Unknown account. Link this device again.' }];
  if (settings === undefined) return [200, { settings: a.settings ? { ...a.settings, name: undefined, partnerName: undefined } : null }];
  const clean = Object.fromEntries(Object.entries(FIELDS).filter(([k, t]) => typeof settings?.[k] === t).map(([k]) => [k, settings[k]]));
  if ('phone' in clean && !validPhone(clean.phone)) delete clean.phone;
  if ('goals' in clean) clean.goals = Array.isArray(clean.goals) ? GOALS.filter((g) => clean.goals.includes(g)) : [];
  if ('goalOther' in clean) clean.goalOther = clean.goalOther.trim().slice(0, 100);
  if (JSON.stringify(clean).length > 8000) return [413, { error: 'Settings too large.' }];
  await saveAccount(id, { ...a, settings: clean });
  return [200, { settings: clean }];
});
