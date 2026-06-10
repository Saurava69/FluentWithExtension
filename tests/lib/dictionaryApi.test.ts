// Unit tests for src/lib/dictionaryApi.ts.
//
// The Free Dictionary API returns an array of entries with nested
// meanings + definitions + phonetics. fetchWord normalizes that into
// a single WordSnapshot. Every defensive branch (no entries, no
// definitions, no examples, no phonetics) needs a test because the
// upstream service routinely returns partial data.

import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWord } from "@/lib/dictionaryApi";

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("dictionaryApi.fetchWord", () => {
  it("returns null for empty / whitespace input without hitting the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchWord("   ")).toBe(null);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hits /api/v2/entries/en/<word> URL-encoded + lowercased", async () => {
    const fetchMock = vi.fn(async () =>
      ok([
        {
          word: "résumé",
          phonetics: [{ text: "/ˈrɛzʊmeɪ/" }],
          meanings: [
            {
              partOfSpeech: "noun",
              definitions: [{ definition: "A summary." }],
            },
          ],
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    await fetchWord("Résumé");
    const [url] = (fetchMock.mock.calls as unknown[][])[0]! as [string];
    expect(url).toBe(
      "https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent("résumé"),
    );
  });

  it("flattens entries → first meaning + first two examples", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      ok([
        {
          word: "run",
          phonetics: [{ text: "/rʌn/" }],
          meanings: [
            {
              partOfSpeech: "verb",
              definitions: [
                { definition: "Move at a pace.", example: "She runs daily." },
                { definition: "Operate or manage.", example: "He runs the team." },
                { definition: "Flow.", example: "The river runs east." },
              ],
            },
          ],
        },
      ]),
    ));
    const r = await fetchWord("run");
    expect(r).toEqual({
      kind: "word",
      headword: "run",
      partOfSpeech: "verb",
      ipa: "/rʌn/",
      definition: "Move at a pace.",
      examples: ["She runs daily.", "He runs the team."],
    });
  });

  it("falls through to the next entry's phonetics when the first has none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      ok([
        {
          word: "lead",
          // No phonetics on first entry.
          meanings: [{ partOfSpeech: "verb", definitions: [{ definition: "Guide." }] }],
        },
        {
          word: "lead",
          phonetics: [{ text: "/lɛd/" }],
          meanings: [{ partOfSpeech: "noun", definitions: [{ definition: "Heavy metal." }] }],
        },
      ]),
    ));
    const r = await fetchWord("lead");
    expect(r?.ipa).toBe("/lɛd/");
    // Definition pulled from the FIRST meaning the API returned, not
    // the one that happened to carry IPA.
    expect(r?.definition).toBe("Guide.");
    expect(r?.partOfSpeech).toBe("verb");
  });

  it("returns null on 404 (Free Dictionary's default for inflected forms)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response("Not Found", { status: 404 }),
    ));
    expect(await fetchWord("notaword")).toBe(null);
  });

  it("returns null when the response is an object (the API's error shape)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({ title: "No Definitions Found" })));
    expect(await fetchWord("anything")).toBe(null);
  });

  it("returns null when the entries have no definitions at all", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok([{ word: "x", meanings: [] }])));
    expect(await fetchWord("x")).toBe(null);
  });

  it("returns null when the network throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("offline");
    }));
    expect(await fetchWord("test")).toBe(null);
  });

  it("returns null on malformed JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response("not-json", { status: 200, headers: { "Content-Type": "application/json" } }),
    ));
    expect(await fetchWord("test")).toBe(null);
  });

  it("uses the headword from the API response when available, lowercased", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      ok([
        {
          word: "Run",
          meanings: [{ partOfSpeech: "verb", definitions: [{ definition: "Move." }] }],
        },
      ]),
    ));
    const r = await fetchWord("RUN");
    expect(r?.headword).toBe("run");
  });
});
