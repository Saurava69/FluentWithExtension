// Player adapter registry.
//
// The captions-overlay logic in src/content/captions.tsx is written
// against this interface so adding a new player site is one entry here
// plus a manifest match-pattern. v1 ships with YouTube only — earlier
// branches had Netflix / Disney+ / Hulu / Prime Video / Vimeo / Hotstar
// adapters but each had its own quirks (deeplinks not supported,
// captions in user-agent shadow roots, anti-bot DOM mangling) that
// made them unreliable. Re-introduce them after a careful per-site
// pass; for now we'd rather a small set of players that just work
// than a long list that's flaky.
//
// What an adapter must answer:
//   1. "Is the current page one I handle?" — host + path predicate.
//   2. "What CSS selectors point at the caption text and the caption
//      box?" — these are the elements we hover-style and observe for
//      add/remove.
//   3. "What's the player container?" — the element our
//      MutationObserver watches and the element we hide AI dots inside.
//   4. "Where's the <video>?" — for play/pause + currentTime.
//   5. "Build me a SaveContext for the current playback state." —
//      videoId / timestamp / source URL with deeplink / video title /
//      channel name. Each site has its own URL convention for "jump
//      to time T" and its own DOM scrape for the metadata.
//
// Native HTML5 <track> captions are deliberately NOT supported. The
// browser renders them inside the video element's user-agent shadow
// root and the spec doesn't expose them as selectable DOM, so there
// is no adapter we can write that would "just work" on a generic
// <video>. README documents this limitation.

import { getYoutubeId, youtubeWatchUrlAt } from "./youtubeId";

/** Snapshot of "where in this player are we right now" — the bits we
 *  need to build a save payload. videoId is allowed to be null for
 *  sites where we can't derive one; when null, the server falls back
 *  to a hash of the sourceUrl for the idempotency key. */
export interface PlayerSaveContext {
  /** Stable identifier for this video on this site, when available.
   *  YouTube: the 11-char ?v= value. */
  videoId: string | null;
  /** Float seconds from the start of the video. */
  timestampSec: number;
  /** Canonical "jump back to this moment" URL. Stored as the saved
   *  item's sourceUrl so existing list views render a working link. */
  sourceUrl: string;
  /** Best-effort scrape of the video / title-of-the-page. */
  videoTitle?: string;
  /** Best-effort scrape of the channel / studio / uploader name. */
  channelName?: string;
}

/** A site adapter. All methods are read-only; pause/play happens
 *  through the <video> element returned by `findVideo()`. Adapters
 *  must be stateless — captions.tsx may pick a different adapter
 *  every navigation when more sites are re-introduced, and we don't
 *  want stale caches surviving the swap. */
export interface PlayerAdapter {
  /** Stable id used in logs and as part of mounted host ids. Lowercase
   *  ASCII, no spaces. The literal type stays open for the future
   *  adapters we expect to re-add (netflix, primevideo, etc.) so
   *  reviving one of them later doesn't require a type-system widen. */
  id: "youtube" | "netflix" | "disneyplus" | "vimeo" | "primevideo";
  /** Human-readable name for tooltips and docs. */
  name: string;

  /** True when this adapter should handle the current page. Called on
   *  every URL change. Cheap: a hostname + pathname check. */
  matches(): boolean;

  /** Selector for the caption TEXT element (the per-line / per-segment
   *  span). Must return elements whose textContent is the caption text
   *  and whose getBoundingClientRect anchors the per-word lookup chip
   *  correctly. Returned as a string so callers can use it in
   *  closest()/querySelector/MutationObserver filters. */
  captionSegmentSelector: string;

  /** Selector for the caption CONTAINER (the outer box that the AI
   *  icon mounts inside). Must be a positioned-or-positionable element
   *  — the icon uses position:absolute. */
  captionWindowSelector: string;

  /** Find the player container we should observe for caption add/
   *  remove and the element we should hide on fullscreen. Falls back
   *  to document.body when the adapter can't locate a real container
   *  yet (page still loading). Adapters should NOT throw — return a
   *  reasonable default. */
  findPlayerContainer(): HTMLElement;

  /** Find the <video> element this adapter's player drives. Used for
   *  pause()/play() and currentTime. Returns null when the player
   *  hasn't mounted yet. */
  findVideo(): HTMLVideoElement | null;

  /** Build a save context for the current playback moment. Called the
   *  instant the user clicks (so the timestamp matches what they saw).
   *  May return null when we can't read the player state — caller
   *  should bail in that case. */
  buildSaveContext(): PlayerSaveContext | null;
}

// ───────────────────────────────────────── YouTube ─────────────────

const YOUTUBE: PlayerAdapter = {
  id: "youtube",
  name: "YouTube",
  matches() {
    return getYoutubeId() !== null;
  },
  captionSegmentSelector: ".ytp-caption-segment",
  captionWindowSelector: ".caption-window",
  findPlayerContainer() {
    return (document.getElementById("movie_player") as HTMLElement | null) ?? document.body;
  },
  findVideo() {
    return (
      document.querySelector<HTMLVideoElement>("video.html5-main-video") ??
      document.querySelector<HTMLVideoElement>("video")
    );
  },
  buildSaveContext() {
    const videoId = getYoutubeId();
    if (!videoId) return null;
    const video = this.findVideo();
    const timestampSec = video?.currentTime ?? 0;
    const titleEl =
      document.querySelector<HTMLElement>("h1.ytd-watch-metadata yt-formatted-string") ??
      document.querySelector<HTMLElement>("h1.ytd-watch-metadata") ??
      document.querySelector<HTMLElement>("h1.title");
    const channelEl =
      document.querySelector<HTMLElement>("ytd-channel-name #text a") ??
      document.querySelector<HTMLElement>("ytd-channel-name #text") ??
      document.querySelector<HTMLElement>("#owner #channel-name a");
    return {
      videoId,
      timestampSec,
      sourceUrl: youtubeWatchUrlAt(videoId, timestampSec),
      videoTitle: titleEl?.textContent?.trim() || undefined,
      channelName: channelEl?.textContent?.trim() || undefined,
    };
  },
};

// Order matters only when matches() overlaps. With one adapter today
// it's just a one-element list; the array shape stays so re-adding
// adapters later is a one-line append.
const ADAPTERS: PlayerAdapter[] = [YOUTUBE];

/** Pick the adapter that matches the current page, or null if none of
 *  them do. Cheap to call on every navigation. */
export function pickAdapter(): PlayerAdapter | null {
  for (const a of ADAPTERS) {
    if (a.matches()) return a;
  }
  return null;
}
