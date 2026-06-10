// Unit tests for src/lib/storage.ts.
//
// Verifies the chrome.storage.local wrappers behave correctly under
// the chrome mock (see tests/setup.ts):
//   - getSettings merges over DEFAULT_SETTINGS so adding a field
//     doesn't break old installs.
//   - setSettings(patch) preserves untouched fields.
//   - prependRecentSave dedupes by id and caps at 20.
//   - whoami cache round-trips.

import { describe, expect, it } from "vitest";
import {
  getSettings,
  setSettings,
  getRecentSaves,
  prependRecentSave,
  getWhoamiCache,
  setWhoamiCache,
} from "@/lib/storage";
import { DEFAULT_SETTINGS, type RecentSave } from "@/lib/types";

function recent(id: string, headword = "test"): RecentSave {
  return {
    id,
    kind: "word",
    surface: headword,
    headword,
    createdAt: new Date(0).toISOString(),
    sourceUrl: "https://example.com",
  };
}

describe("storage.ts", () => {
  describe("getSettings", () => {
    it("returns DEFAULT_SETTINGS when nothing has been saved", async () => {
      const s = await getSettings();
      expect(s).toEqual(DEFAULT_SETTINGS);
    });

    it("merges saved settings over the defaults", async () => {
      // Pretend a saved-only-token install. Other fields should fill
      // in from defaults — the upgrade path that protected us when
      // we added new toggles.
      await chrome.storage.local.set({ settings: { token: "flw_abc" } });
      const s = await getSettings();
      expect(s.token).toBe("flw_abc");
      expect(s.autoShowOnSelect).toBe(DEFAULT_SETTINGS.autoShowOnSelect);
      expect(s.targetLanguage).toBe(DEFAULT_SETTINGS.targetLanguage);
    });
  });

  describe("setSettings", () => {
    it("preserves untouched fields when patching one field", async () => {
      await setSettings({ token: "flw_first" });
      await setSettings({ targetLanguage: "es" });
      const s = await getSettings();
      expect(s.token).toBe("flw_first");
      expect(s.targetLanguage).toBe("es");
    });

    it("returns the merged result so the caller doesn't need to re-read", async () => {
      const s = await setSettings({ theme: "dark" });
      expect(s.theme).toBe("dark");
    });
  });

  describe("getRecentSaves", () => {
    it("returns [] when no saves yet", async () => {
      expect(await getRecentSaves()).toEqual([]);
    });
  });

  describe("prependRecentSave", () => {
    it("prepends new saves to the front of the list", async () => {
      await prependRecentSave(recent("a"));
      await prependRecentSave(recent("b"));
      const r = await getRecentSaves();
      expect(r.map((x) => x.id)).toEqual(["b", "a"]);
    });

    it("dedupes by id (re-saving moves the item to the front, no dup)", async () => {
      await prependRecentSave(recent("a", "alpha"));
      await prependRecentSave(recent("b", "beta"));
      // Re-save 'a' with a fresh entry — should appear once at the
      // front, not twice.
      await prependRecentSave(recent("a", "alpha"));
      const r = await getRecentSaves();
      expect(r.map((x) => x.id)).toEqual(["a", "b"]);
    });

    it("caps the recent-saves list at 20", async () => {
      for (let i = 0; i < 25; i++) await prependRecentSave(recent(`id-${i}`));
      const r = await getRecentSaves();
      expect(r).toHaveLength(20);
      // The newest 20 survive.
      expect(r[0]!.id).toBe("id-24");
      expect(r[19]!.id).toBe("id-5");
    });
  });

  describe("whoami cache", () => {
    it("round-trips email + name + checkedAt", async () => {
      await setWhoamiCache({ email: "u@example.com", name: "Una", checkedAt: 12345 });
      const cached = await getWhoamiCache();
      expect(cached).toEqual({ email: "u@example.com", name: "Una", checkedAt: 12345 });
    });

    it("round-trips mymemoryDe when present", async () => {
      await setWhoamiCache({
        email: "u****@example.com",
        name: "Una",
        mymemoryDe: "abc123def456@fluentwith.com",
        checkedAt: 12345,
      });
      const cached = await getWhoamiCache();
      expect(cached?.mymemoryDe).toBe("abc123def456@fluentwith.com");
    });

    it("returns null when never set", async () => {
      expect(await getWhoamiCache()).toBe(null);
    });

    it("setWhoamiCache(null) clears the cache (sign-out path)", async () => {
      await setWhoamiCache({ email: "u@example.com", name: "Una", checkedAt: 1 });
      await setWhoamiCache(null);
      expect(await getWhoamiCache()).toBe(null);
    });
  });
});
