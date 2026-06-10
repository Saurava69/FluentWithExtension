// Unit tests for src/lib/translateApi.ts.
//
// MyMemory's response shape is loose; we lock down the parser:
//   - URL contains q (encoded) + langpair.
//   - Empty input short-circuits without hitting the network.
//   - 200 responseStatus + translatedText → returned trimmed.
//   - Non-200 responseStatus → throw with responseDetails as message.
//   - HTTP non-2xx → throw with `translate http <status>` shape.
//   - Inputs > 500 chars are truncated (MyMemory's documented free
//     limit; we cap client-side to avoid the 414 URI Too Long path).
//
// Plus the rate-limit handling layer:
//   - Repeat translates of the same (lang, text) hit the in-memory cache.
//   - When a whoami mymemoryDe is cached, we pass `de=<id>` to lift
//     the daily quota from 5K to 50K words.
//   - Burst-rate failures (HTTP 5xx, responseStatus 429) trigger one
//     silent retry; daily-cap failures (responseStatus 403) do not.

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { translate, _resetTranslateCacheForTests } from "@/lib/translateApi";
import { setWhoamiCache } from "@/lib/storage";

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** Read the URL the n-th fetch call used. We type the mock as a
 *  call-with-arbitrary-args function so vi.fn's default `[]` arg
 *  inference doesn't trip noUncheckedIndexedAccess. */
function nthFetchUrl(mock: MockInstance, n: number): string {
  const calls = mock.mock.calls as unknown[][];
  const args = calls[n];
  return args && typeof args[0] === "string" ? args[0] : "";
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  // Cache is module-scope and persists across tests within a file.
  // Reset it so the first call in each test always exercises the
  // network path (or its mock).
  _resetTranslateCacheForTests();
});

describe("translateApi.translate", () => {
  it("short-circuits on whitespace input without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const r = await translate("   ", "hi");
    expect(r.translated).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("builds the URL with q (URL-encoded) + langpair", async () => {
    const fetchMock = vi.fn(async () =>
      ok({ responseData: { translatedText: "नमस्ते" }, responseStatus: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await translate("hello world", "hi");
    const parsed = new URL(nthFetchUrl(fetchMock, 0));
    expect(parsed.origin + parsed.pathname).toBe("https://api.mymemory.translated.net/get");
    expect(parsed.searchParams.get("q")).toBe("hello world");
    expect(parsed.searchParams.get("langpair")).toBe("en|hi");
  });

  it("uses the source language passed in (default en)", async () => {
    const fetchMock = vi.fn(async () =>
      ok({ responseData: { translatedText: "ciao" }, responseStatus: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await translate("hello", "it", "en");
    expect(new URL(nthFetchUrl(fetchMock, 0)).searchParams.get("langpair")).toBe("en|it");

    await translate("hola", "en", "es");
    expect(new URL(nthFetchUrl(fetchMock, 1)).searchParams.get("langpair")).toBe("es|en");
  });

  it("trims the translated text", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      ok({ responseData: { translatedText: "  hola  " }, responseStatus: 200 }),
    ));
    const r = await translate("hello", "es");
    expect(r.translated).toBe("hola");
  });

  it("truncates inputs over 500 characters before sending (free-tier safety)", async () => {
    const fetchMock = vi.fn(async () =>
      ok({ responseData: { translatedText: "x" }, responseStatus: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const long = "a".repeat(800);
    await translate(long, "hi");
    const q = new URL(nthFetchUrl(fetchMock, 0)).searchParams.get("q") ?? "";
    expect(q.length).toBe(500);
  });

  it("throws with responseDetails when responseStatus is not 200", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      ok({
        responseData: { translatedText: "" },
        responseStatus: 403,
        responseDetails: "QUOTA EXCEEDED",
      }),
    ));
    await expect(translate("hello", "hi")).rejects.toThrow("QUOTA EXCEEDED");
  });

  it("throws with `translate <status>` when responseDetails is missing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      ok({ responseData: { translatedText: "" }, responseStatus: 429 }),
    ));
    await expect(translate("hello", "hi")).rejects.toThrow("translate 429");
  });

  it("throws on HTTP non-2xx", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("oops", { status: 503 })));
    await expect(translate("hello", "hi")).rejects.toThrow("translate http 503");
  });

  it("throws on empty translatedText even with 200 status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      ok({ responseData: { translatedText: "" }, responseStatus: 200 }),
    ));
    await expect(translate("hello", "hi")).rejects.toThrow("translate empty response");
  });

  describe("rate-limit + quota handling", () => {
    it("caches successful translations (no second network call for the same input)", async () => {
      const fetchMock = vi.fn(async () =>
        ok({ responseData: { translatedText: "hola" }, responseStatus: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const a = await translate("hello", "es");
      const b = await translate("hello", "es");
      expect(a.translated).toBe("hola");
      expect(b.translated).toBe("hola");
      // Only one network call — second was served from cache.
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("normalizes case for cache hits ('Hello' and 'hello' share an entry)", async () => {
      const fetchMock = vi.fn(async () =>
        ok({ responseData: { translatedText: "hola" }, responseStatus: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      await translate("Hello", "es");
      await translate("hello", "es");
      await translate("HELLO  ", "es");
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("does NOT share cache across language pairs", async () => {
      const fetchMock = vi.fn(async () =>
        ok({ responseData: { translatedText: "out" }, responseStatus: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      await translate("hello", "es");
      await translate("hello", "fr");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("appends `de=<mymemoryDe>` when whoami is cached (lifts cap to 50K/day)", async () => {
      await setWhoamiCache({
        email: "u****@example.com",
        name: null,
        mymemoryDe: "abc123def456@fluentwith.com",
        checkedAt: 1,
      });
      const fetchMock = vi.fn(async () =>
        ok({ responseData: { translatedText: "hola" }, responseStatus: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      await translate("hello", "es");
      const url = nthFetchUrl(fetchMock, 0);
      expect(new URL(url).searchParams.get("de")).toBe("abc123def456@fluentwith.com");
    });

    it("does NOT fall back to the redacted email when mymemoryDe is missing (legacy cache shape)", async () => {
      // A pre-redaction cache only has `email`, no `mymemoryDe`. We must
      // NOT pass the email as `de=` because (a) post-redaction the email
      // is the redacted form, and (b) even pre-redaction it would
      // collapse many users into one MyMemory bucket. Skip the de=
      // boost until the user re-verifies and gets a fresh cache.
      await setWhoamiCache({
        email: "u@example.com",
        name: null,
        checkedAt: 1,
      });
      const fetchMock = vi.fn(async () =>
        ok({ responseData: { translatedText: "hola" }, responseStatus: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      await translate("hello", "es");
      const url = nthFetchUrl(fetchMock, 0);
      expect(new URL(url).searchParams.get("de")).toBe(null);
    });

    it("does NOT append `de=` when there's no cached whoami", async () => {
      const fetchMock = vi.fn(async () =>
        ok({ responseData: { translatedText: "hola" }, responseStatus: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      await translate("hello", "es");
      const url = nthFetchUrl(fetchMock, 0);
      expect(new URL(url).searchParams.get("de")).toBe(null);
    });

    it("retries once silently on HTTP 5xx (burst rate)", async () => {
      // First call fails with 503, second succeeds.
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response("oops", { status: 503 }))
        .mockResolvedValueOnce(
          ok({ responseData: { translatedText: "hola" }, responseStatus: 200 }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const r = await translate("hello", "es");
      expect(r.translated).toBe("hola");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("retries once silently on responseStatus 429", async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(
          ok({ responseData: { translatedText: "" }, responseStatus: 429, responseDetails: "BURST" }),
        )
        .mockResolvedValueOnce(
          ok({ responseData: { translatedText: "hola" }, responseStatus: 200 }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const r = await translate("hello", "es");
      expect(r.translated).toBe("hola");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("does NOT retry on responseStatus 403 (daily-cap wall — surface immediately)", async () => {
      const fetchMock = vi.fn(async () =>
        ok({
          responseData: { translatedText: "" },
          responseStatus: 403,
          responseDetails: "MYMEMORY DAILY TRANSLATION LIMIT EXCEEDED",
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      await expect(translate("hello", "hi")).rejects.toThrow(/DAILY TRANSLATION LIMIT EXCEEDED/);
      // Single attempt — daily cap doesn't clear in 500ms.
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("throws after two failures even on burst-rate (no infinite loop)", async () => {
      const fetchMock = vi.fn(async () => new Response("oops", { status: 503 }));
      vi.stubGlobal("fetch", fetchMock);
      await expect(translate("hello", "hi")).rejects.toThrow("translate http 503");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("falsy-cache: a failed translate is NOT cached (next call retries)", async () => {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response("oops", { status: 503 }))
        .mockResolvedValueOnce(new Response("oops", { status: 503 }))
        .mockResolvedValueOnce(
          ok({ responseData: { translatedText: "hola" }, responseStatus: 200 }),
        );
      vi.stubGlobal("fetch", fetchMock);
      await expect(translate("hello", "es")).rejects.toThrow();
      // Second attempt hits the network again (cache didn't poison).
      const r = await translate("hello", "es");
      expect(r.translated).toBe("hola");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });
});
