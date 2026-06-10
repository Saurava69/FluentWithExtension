// Helpers for parsing YouTube watch-page URLs.
//
// Shared between the "Practice button" content script (youtube.ts) and
// the captions-lookup content script (captions.ts). Kept tiny and
// dependency-free so importing it from either entry point doesn't pull
// React or the lib/storage module along for the ride.

/** Returns the 11-char videoId for the current location, or null when
 *  we're not on a watch page (homepage, channel page, search results,
 *  /shorts, etc.). The strict regex guards against `?v=ABC` shortlinks
 *  that aren't real video ids. */
export function getYoutubeId(): string | null {
  if (location.hostname !== "www.youtube.com" && location.hostname !== "m.youtube.com") return null;
  if (location.pathname !== "/watch") return null;
  const v = new URLSearchParams(location.search).get("v");
  if (!v || !/^[A-Za-z0-9_-]{11}$/.test(v)) return null;
  return v;
}

/** Build the canonical "jump to this exact moment" URL for a save. We
 *  truncate timestamps to whole seconds in the URL because YouTube's
 *  player only seeks to integer-second `t` values reliably; the precise
 *  float is preserved separately in videoMetadata.timestampSec. */
export function youtubeWatchUrlAt(videoId: string, timestampSec: number): string {
  const t = Math.max(0, Math.floor(timestampSec));
  return `https://www.youtube.com/watch?v=${videoId}&t=${t}`;
}
