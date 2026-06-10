// Per-test global setup.
//
// Provides:
//   - chrome.* mocks (chrome.storage.local with an in-memory map,
//     chrome.runtime stubs).
//   - import.meta.env shim for VITE_FLUENTWITH_API_BASE so api.ts
//     reads a stable default in tests without needing a .env file.
//   - Reset hooks so each test sees a fresh storage map.
//
// We deliberately don't mock fetch globally — most tests stub fetch
// per-test via vi.stubGlobal so they can assert call arguments.

import { afterEach, beforeEach, vi } from "vitest";

// In-memory store backing chrome.storage.local. We keep a single
// instance for the file lifetime and clear it per-test below.
const storageState: Record<string, unknown> = {};

function makeChromeMock() {
  return {
    storage: {
      local: {
        get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
          if (keys == null) return { ...storageState };
          if (typeof keys === "string") {
            return keys in storageState ? { [keys]: storageState[keys] } : {};
          }
          if (Array.isArray(keys)) {
            const out: Record<string, unknown> = {};
            for (const k of keys) if (k in storageState) out[k] = storageState[k];
            return out;
          }
          // Object form: defaults
          const out: Record<string, unknown> = {};
          for (const [k, def] of Object.entries(keys)) {
            out[k] = k in storageState ? storageState[k] : def;
          }
          return out;
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) storageState[k] = v;
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          const arr = Array.isArray(keys) ? keys : [keys];
          for (const k of arr) delete storageState[k];
        }),
        clear: vi.fn(async () => {
          for (const k of Object.keys(storageState)) delete storageState[k];
        }),
      },
      sync: {
        // Tests should never write to sync; if they do, throw loudly.
        get: vi.fn(async () => {
          throw new Error("chrome.storage.sync is intentionally unmocked — use storage.local");
        }),
        set: vi.fn(async () => {
          throw new Error("chrome.storage.sync is intentionally unmocked — use storage.local");
        }),
      },
    },
    runtime: {
      // Most tests don't need real runtime APIs; stubs are enough to
      // satisfy `if (chrome.runtime.id)` style guards.
      id: "test-extension-id",
      sendMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  };
}

// Install on the global before any test runs.
(globalThis as { chrome?: unknown }).chrome = makeChromeMock();

// happy-dom doesn't ship a usable DOMRect constructor in older versions;
// shim a minimal one so Selection tests can construct fake rects.
if (typeof (globalThis as { DOMRect?: unknown }).DOMRect === "undefined") {
  class FakeDOMRect {
    x: number; y: number; width: number; height: number;
    top: number; left: number; right: number; bottom: number;
    constructor(x = 0, y = 0, width = 0, height = 0) {
      this.x = x; this.y = y; this.width = width; this.height = height;
      this.top = y; this.left = x;
      this.right = x + width; this.bottom = y + height;
    }
    toJSON() { return { ...this }; }
  }
  (globalThis as { DOMRect?: unknown }).DOMRect = FakeDOMRect;
}

beforeEach(() => {
  // Fresh storage per test so order doesn't matter.
  for (const k of Object.keys(storageState)) delete storageState[k];
  // Re-install chrome to clear vi.fn() call history on the spies.
  (globalThis as { chrome?: unknown }).chrome = makeChromeMock();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
