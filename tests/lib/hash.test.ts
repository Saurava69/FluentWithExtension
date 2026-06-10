// Unit tests for src/lib/hash.ts.
//
// Three things to lock in: SHA-256 + SHA-1 hex output match the
// canonical NIST test vectors (so any bug in the WebCrypto path
// surfaces immediately), and normalizeSentence collapses whitespace
// + lowercases consistently with the server's sentenceKey().

import { describe, expect, it } from "vitest";
import { sha256Hex, sha1Hex, normalizeSentence } from "@/lib/hash";

describe("hash.ts", () => {
  describe("sha256Hex", () => {
    it("matches the NIST test vector for the empty string", async () => {
      // Canonical: SHA-256("") = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
      expect(await sha256Hex("")).toBe(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      );
    });

    it("matches the NIST test vector for 'abc'", async () => {
      expect(await sha256Hex("abc")).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
    });

    it("returns 64 lowercase hex chars regardless of input", async () => {
      const r = await sha256Hex("the quick brown fox");
      expect(r).toMatch(/^[0-9a-f]{64}$/);
    });

    it("handles unicode without throwing (UTF-8 encoded)", async () => {
      // Different inputs should produce different digests.
      const a = await sha256Hex("café");
      const b = await sha256Hex("cafe");
      expect(a).not.toBe(b);
      expect(a).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe("sha1Hex", () => {
    it("matches the NIST test vector for 'abc'", async () => {
      expect(await sha1Hex("abc")).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
    });

    it("returns 40 lowercase hex chars", async () => {
      const r = await sha1Hex("hello world");
      expect(r).toMatch(/^[0-9a-f]{40}$/);
    });
  });

  describe("normalizeSentence", () => {
    it("trims, lowercases, and collapses interior whitespace", () => {
      expect(normalizeSentence("  The   QUICK\tbrown\nfox  ")).toBe("the quick brown fox");
    });

    it("returns empty string for whitespace-only input", () => {
      expect(normalizeSentence("   ")).toBe("");
    });

    it("preserves punctuation (we want clipId stability, not normalization)", () => {
      // Punctuation differences should produce different keys; the
      // server side relies on this so "He goes." and "He goes!" are
      // separate saves.
      expect(normalizeSentence("He goes.")).toBe("he goes.");
      expect(normalizeSentence("He goes!")).toBe("he goes!");
    });
  });
});
