// Typed wrappers around chrome.storage.local.
//
// We use storage.local (not .sync) so the access token never syncs across
// devices through Chrome's account-bound sync. If a user wants the same
// extension on two machines, they generate two tokens.

import {
  DEFAULT_SETTINGS,
  type ExtSettings,
  type RecentSave,
  type WhoamiCache,
} from "./types";

const SETTINGS_KEY = "settings";
const RECENTS_KEY = "recentSaves";
const WHOAMI_KEY = "whoami";
const RECENTS_CAP = 20;

export async function getSettings(): Promise<ExtSettings> {
  const got = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = got[SETTINGS_KEY] as Partial<ExtSettings> | undefined;
  // Merge over defaults so adding a field doesn't break old installs.
  return { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
}

export async function setSettings(patch: Partial<ExtSettings>): Promise<ExtSettings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function getRecentSaves(): Promise<RecentSave[]> {
  const got = await chrome.storage.local.get(RECENTS_KEY);
  return (got[RECENTS_KEY] as RecentSave[] | undefined) ?? [];
}

export async function prependRecentSave(item: RecentSave): Promise<RecentSave[]> {
  const cur = await getRecentSaves();
  // Dedup by id (re-saves of the same item shouldn't pile up).
  const filtered = cur.filter((r) => r.id !== item.id);
  const next = [item, ...filtered].slice(0, RECENTS_CAP);
  await chrome.storage.local.set({ [RECENTS_KEY]: next });
  return next;
}

export async function getWhoamiCache(): Promise<WhoamiCache | null> {
  const got = await chrome.storage.local.get(WHOAMI_KEY);
  return (got[WHOAMI_KEY] as WhoamiCache | null | undefined) ?? null;
}

export async function setWhoamiCache(cache: WhoamiCache | null): Promise<void> {
  await chrome.storage.local.set({ [WHOAMI_KEY]: cache });
}
