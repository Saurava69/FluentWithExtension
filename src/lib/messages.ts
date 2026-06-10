// Strongly-typed message envelope between content script, popup, options,
// and the background service worker.
//
// Everything that touches the network (Free Dictionary, MyMemory,
// FluentWith /api/ext/*) is funneled through the SW so we have one place
// to add caching, retries, and error logging. The exception is the Chrome
// built-in Prompt API, which only exists in window contexts (content
// script, popup, options), so it's invoked directly from the content
// script without a round-trip.

import type {
  DefinitionSnapshot,
  ExtensionSavePayload,
  RecentSave,
  WordSnapshot,
} from "./types";

export type ExtMessage =
  | { type: "WORD_LOOKUP"; headword: string }
  | { type: "TRANSLATE"; text: string; targetLang: string }
  | { type: "SAVE"; payload: ExtensionSavePayload }
  | { type: "WHOAMI" }
  | { type: "EXPLAIN_FALLBACK"; text: string; kind: "word" | "sentence" };

export type WordLookupResponse =
  | { ok: true; snapshot: WordSnapshot; source: "dictionary_api" }
  | { ok: false; error: string };

export type TranslateResponse =
  | { ok: true; translated: string; source: "mymemory" }
  | { ok: false; error: string };

export type SaveResponse =
  | { ok: true; existed: boolean; recent: RecentSave }
  | { ok: false; error: string; status?: number };

export type WhoamiResponse =
  | { ok: true; email: string; name: string | null }
  | { ok: false; error: string; status?: number };

/** Server-fallback Explain - hits POST /api/ext/lookup with kind:"sentence"
 *  (or "word" for a one-line "explain this word simply" using the same
 *  cheap-model path). Used when the on-device Chrome Prompt API isn't
 *  available. Status is forwarded so the popover can prompt re-auth on
 *  401/410. */
export type ExplainFallbackResponse =
  | { ok: true; explanation: string }
  | { ok: false; error: string; status?: number };

export type ExtResponse =
  | WordLookupResponse
  | TranslateResponse
  | SaveResponse
  | WhoamiResponse
  | ExplainFallbackResponse;

/** Re-exported for ergonomics in the SW dispatcher. */
export type { DefinitionSnapshot, ExtensionSavePayload, RecentSave };
