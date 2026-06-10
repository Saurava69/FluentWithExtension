// Unit tests for src/lib/api.ts.
//
// Three behaviors that matter on the hot path:
//   1. apiBase() trims trailing slashes and prefers the saved
//      override over the env default — token-pasting test was the
//      only thing that protected this in early iterations.
//   2. saveItem / whoami construct the right URL + Authorization
//      header.
//   3. Non-2xx responses produce FluentwithApiError carrying both the
//      status and a message read from the JSON body when present.

import { afterEach, describe, expect, it, vi } from "vitest";
import { apiBase, FluentwithApiError, saveItem, whoami } from "@/lib/api";
import { setSettings } from "@/lib/storage";
import type { ExtensionSavePayload } from "@/lib/types";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

function samplePayload(): ExtensionSavePayload {
  // Minimal-but-realistic payload mirroring what background/router.ts
  // sends today. Field shape verified against ExtensionSavePayload in
  // src/lib/types.ts.
  return {
    kind: "word",
    headword: "ephemeral",
    surface: "ephemeral",
    sourceUrl: "https://example.com/article",
    sourcePageTitle: "Test article",
    contextSentence: "The fame was ephemeral.",
    definitionSnapshot: {
      kind: "word",
      headword: "ephemeral",
      definition: "Lasting for a very short time.",
      examples: ["The fame was ephemeral."],
    },
  } as ExtensionSavePayload;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api.ts", () => {
  describe("apiBase", () => {
    it("falls back to https://fluentwith.com when no override is set", async () => {
      // The setup mock starts with empty storage; getSettings() will
      // return DEFAULT_SETTINGS (apiBaseOverride: "").
      const base = await apiBase();
      expect(base).toBe("https://fluentwith.com");
    });

    it("prefers the saved override over the env default", async () => {
      await setSettings({ apiBaseOverride: "https://staging.fluentwith.com" });
      expect(await apiBase()).toBe("https://staging.fluentwith.com");
    });

    it("trims trailing slashes from the resolved base", async () => {
      await setSettings({ apiBaseOverride: "https://staging.fluentwith.com////" });
      expect(await apiBase()).toBe("https://staging.fluentwith.com");
    });

    it("strips whitespace before stripping slashes", async () => {
      await setSettings({ apiBaseOverride: "  https://example.com/  " });
      // Note: the inner regex only removes trailing slashes after the
      // trim; the URL itself is whatever the user pasted.
      expect(await apiBase()).toBe("https://example.com");
    });
  });

  describe("saveItem", () => {
    it("POSTs to /api/ext/saved-items with Bearer token + JSON body", async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({
          ok: true,
          existed: false,
          item: {
            id: "row-1",
            kind: "word",
            surface: "ephemeral",
            headword: "ephemeral",
            createdAt: "2026-06-08T00:00:00Z",
          },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const payload = samplePayload();
      const res = await saveItem("flw_TOKEN", payload);

      // Single fetch call, right URL, right headers.
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, init] = (fetchMock.mock.calls as unknown[][])[0]! as [string, RequestInit | undefined];
      expect(url).toBe("https://fluentwith.com/api/ext/saved-items");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer flw_TOKEN");
      expect(headers["Content-Type"]).toBe("application/json");
      expect(JSON.parse(init?.body as string)).toEqual(payload);

      // Mapped result shape.
      expect(res.existed).toBe(false);
      expect(res.recent.id).toBe("row-1");
      expect(res.recent.headword).toBe("ephemeral");
      expect(res.sourceUrl).toBe(payload.sourceUrl);
    });

    it("forwards the server's `existed: true` flag for re-saves", async () => {
      vi.stubGlobal("fetch", vi.fn(async () =>
        jsonResponse({
          ok: true,
          existed: true,
          item: {
            id: "row-1", kind: "word", surface: "x", headword: "x", createdAt: "0",
          },
        }),
      ));
      const res = await saveItem("flw_TOKEN", samplePayload());
      expect(res.existed).toBe(true);
    });

    it("throws FluentwithApiError with the body's `error` field on non-2xx", async () => {
      vi.stubGlobal("fetch", vi.fn(async () =>
        jsonResponse({ error: "token expired" }, { status: 401, statusText: "Unauthorized" }),
      ));
      await expect(saveItem("flw_TOKEN", samplePayload())).rejects.toMatchObject({
        name: "FluentwithApiError",
        status: 401,
        message: "token expired",
      });
    });

    it("falls back to statusText when the error body isn't JSON", async () => {
      vi.stubGlobal("fetch", vi.fn(async () =>
        new Response("Bad Gateway", { status: 502, statusText: "Bad Gateway" }),
      ));
      await expect(saveItem("flw_TOKEN", samplePayload())).rejects.toMatchObject({
        status: 502,
        message: "Bad Gateway",
      });
    });

    it("propagates network failures (fetch rejection)", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }));
      await expect(saveItem("flw_TOKEN", samplePayload())).rejects.toBeInstanceOf(TypeError);
    });
  });

  describe("whoami", () => {
    it("GETs /api/ext/whoami with the Bearer token", async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({
          ok: true,
          email: "u****@example.com",
          name: "Una",
          mymemoryDe: "abc123def456@fluentwith.com",
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const r = await whoami("flw_TOKEN");
      const [url, init] = (fetchMock.mock.calls as unknown[][])[0]! as [string, RequestInit | undefined];
      expect(url).toBe("https://fluentwith.com/api/ext/whoami");
      expect(init?.method).toBe("GET");
      const headers = init?.headers as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer flw_TOKEN");
      // Should NOT send Content-Type on a GET (we only set it on POSTs).
      expect(headers["Content-Type"]).toBeUndefined();

      expect(r).toEqual({
        email: "u****@example.com",
        name: "Una",
        mymemoryDe: "abc123def456@fluentwith.com",
      });
    });

    it("returns undefined mymemoryDe for older servers that don't include it", async () => {
      // Older fluentwith.com deployments won't return mymemoryDe. The
      // client must accept the response and surface undefined; the
      // translateApi layer falls back to the no-de IP-tier cap.
      vi.stubGlobal("fetch", vi.fn(async () =>
        jsonResponse({ ok: true, email: "u@example.com", name: "Una" }),
      ));
      const r = await whoami("flw_TOKEN");
      expect(r.mymemoryDe).toBeUndefined();
    });

    it("preserves null name from the server", async () => {
      vi.stubGlobal("fetch", vi.fn(async () =>
        jsonResponse({ ok: true, email: "u@example.com", name: null }),
      ));
      const r = await whoami("flw_TOKEN");
      expect(r.name).toBe(null);
    });

    it("throws FluentwithApiError on 410 Gone (revoked token)", async () => {
      vi.stubGlobal("fetch", vi.fn(async () =>
        jsonResponse({ error: "token revoked" }, { status: 410 }),
      ));
      await expect(whoami("flw_TOKEN")).rejects.toMatchObject({
        status: 410,
        message: "token revoked",
      });
    });
  });

  describe("FluentwithApiError", () => {
    it("carries name + status + message", () => {
      const err = new FluentwithApiError(429, "rate-limited");
      expect(err.name).toBe("FluentwithApiError");
      expect(err.status).toBe(429);
      expect(err.message).toBe("rate-limited");
      expect(err).toBeInstanceOf(Error);
    });
  });
});
