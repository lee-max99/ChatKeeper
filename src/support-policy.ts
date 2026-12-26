export const supportKey = 'supportPreferences';
export const cooldown = 7 * 24 * 60 * 60 * 1000;
export type Preferences = { successes: number; lastShown?: number; muted?: boolean };

export function recordSuccess(previous: Preferences, now: number, random = Math.random) {
  const next = { ...previous, successes: previous.successes + 1 };
  const invite = !next.muted && next.successes > 5 &&
    (next.lastShown === undefined || now - next.lastShown >= cooldown) && random() < 0.1;
  if (invite) next.lastShown = now;
  return { next, invite };
}

// One writer across all tabs, the toolbar popup and project exports.
let queue = Promise.resolve();
export function updateSupport(mute: boolean) {
  const work = queue.then(async () => {
    const stored = await chrome.storage.local.get<Record<string, Preferences>>(supportKey);
    const previous = stored[supportKey] ?? { successes: 0 };
    if (previous.muted) return false;
    const { next, invite } = mute
      ? { next: { ...previous, muted: true }, invite: false }
      : recordSuccess(previous, Date.now());
    await chrome.storage.local.set({ [supportKey]: next });
    return invite;
  });
  queue = work.then(() => {}, () => {});
  return work;
}
