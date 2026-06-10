// Shared types between the FluentWith Next.js backend and this extension.
// Kept in lock-step manually with src/lib/db/schema/video.ts on the server -
// when DefinitionSnapshot changes server-side, update this file too. The
// alternative (importing from the monorepo) would couple build configs in
// a way that's not worth it for this small surface.

export type WordSnapshot = {
  kind: "word";
  headword: string;
  partOfSpeech?: string;
  ipa?: string;
  definition: string;
  examples: string[];
};

export type SentenceSnapshot = {
  kind: "sentence";
  explanation: string;
  paraphrase: string;
  idioms?: string[];
};

export type DefinitionSnapshot = WordSnapshot | SentenceSnapshot;

/** What we store in chrome.storage.local for the popup's "recently saved"
 *  list. Capped at 20 entries. Distinct from the server's SavedItemRow -
 *  we keep only what the popup needs to render. */
export interface RecentSave {
  id: string;
  kind: "word" | "sentence";
  surface: string;
  headword: string;
  /** ISO string. */
  createdAt: string;
  sourceUrl: string;
}

export interface ExtSettings {
  /** Personal access token from /account/extension. Empty = not connected. */
  token: string;
  /** Override for the API base; falls back to the build-time env. Useful
   *  for local dev where the bundled value might point at production. */
  apiBaseOverride: string;
  /** Show the chip immediately for a single-word selection (vs requiring
   *  a click on a tiny dot). Default true. */
  autoShowOnSelect: boolean;
  /** ISO 639-1 target language for the Translate tab. */
  targetLanguage: string;
  /** Light / Dark / Match the page (best-effort). */
  theme: "light" | "dark" | "system";
  /** Show the floating "Practice" button on YouTube watch pages. Default
   *  true. Set to false from Options if it gets in the way of YouTube's
   *  own UI. */
  enableYoutubeButton: boolean;
  /** Click any word in a YouTube caption to look it up + save it. The
   *  video pauses on click and the saved item links back to the
   *  timestamp. Default true. Set to false if the cursor change /
   *  click interception conflicts with another extension you use on
   *  YouTube. */
  enableYoutubeCaptionLookup: boolean;
  /** Show a small "Explain caption" pill above the caption bar on
   *  YouTube watch pages. One click pauses the video and asks
   *  Chrome's on-device AI (or the server fallback) to explain the
   *  current caption in plain English. Independent of the per-word
   *  click-to-lookup setting so users can keep one and skip the
   *  other. Default true. */
  enableYoutubeCaptionExplain: boolean;
}

export const DEFAULT_SETTINGS: ExtSettings = {
  token: "",
  apiBaseOverride: "",
  autoShowOnSelect: true,
  targetLanguage: "hi",
  theme: "system",
  enableYoutubeButton: true,
  enableYoutubeCaptionLookup: true,
  enableYoutubeCaptionExplain: true,
};

/**
 * Settings shape the content scripts see.
 *
 * Content scripts run on `<all_urls>` and on every YouTube watch page;
 * they only ever check whether a token is present (the actual SAVE call
 * happens in the background SW, which reads the raw token from storage
 * itself). Passing the raw token into the content-script branch is
 * therefore unnecessary blast-radius — if a future XSS landed in this
 * code, the token would be in memory on every page the user visits.
 *
 * Defense-in-depth: derive a `ContentSettings` (everything except
 * `token`, plus a `hasToken` boolean) and only ever pipe THAT into
 * useState in content/index.tsx and content/captions.tsx.
 */
export type ContentSettings = Omit<ExtSettings, "token"> & {
  /** True iff a non-empty access token is present in storage. */
  hasToken: boolean;
};

export function toContentSettings(s: ExtSettings): ContentSettings {
  // Destructure to drop `token` from the projection; the spread that
  // follows must NOT include it.
  const { token, ...rest } = s;
  void token; // intentionally unused — the whole point is to drop it
  return { ...rest, hasToken: !!s.token };
}

export const DEFAULT_CONTENT_SETTINGS: ContentSettings = toContentSettings(DEFAULT_SETTINGS);

export interface WhoamiCache {
  /** Redacted form (e.g. "s****@sap.com"). Safe to display in UI. */
  email: string;
  name: string | null;
  /** Stable, opaque identifier for MyMemory's `de=` param (lifts the
   *  free-tier word cap from 5K → 50K/day). NOT the user's real email
   *  — sha256(userId)-derived, served from /api/ext/whoami. Optional
   *  so older caches (pre-this-field) keep deserializing. */
  mymemoryDe?: string;
  /** Unix ms when /api/ext/whoami last returned ok. Used to grey the
   *  status indicator if it's been a while since we verified. */
  checkedAt: number;
}

/** What the content script sends to the backend's /api/ext/saved-items.
 *  Keep this in sync with the Zod schema in that route. */
export interface ExtensionSavePayload {
  kind: "word" | "sentence";
  headword: string;
  surface: string;
  sourceUrl: string;
  sourcePageTitle: string;
  contextSentence: string;
  definitionSnapshot: DefinitionSnapshot;
  /** Set when the save originated from a YouTube caption click. The
   *  server stores this in the existing `note` JSON blob so the SRS
   *  card can later render a "Jump back to 0:42" link without any DB
   *  schema changes. Optional — generic-page saves omit it. */
  videoMetadata?: {
    /** YouTube video id (the 11-char ?v= value). */
    videoId: string;
    /** Float seconds from the start of the video. We don't round on the
     *  client so we can render a precise re-scrub later. */
    timestampSec: number;
    /** Best-effort scrape of the video title; may be empty if YT's DOM
     *  hasn't settled yet at click time. */
    videoTitle?: string;
    /** Best-effort scrape of the channel name. */
    channelName?: string;
  };
}
