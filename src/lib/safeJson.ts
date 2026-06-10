// Bounded JSON reader for `fetch` responses.
//
// `await res.json()` is unbounded — Chrome will happily allocate many
// megabytes of heap before the parser finishes if the response body is
// huge. That's a real concern for two reasons:
//
//   1. The user-configurable `apiBaseOverride` lets a user point our
//      bearer-authed requests at any HTTPS host, including one running
//      a malicious / buggy server that returns a 500 MB blob.
//   2. A network-level adversary on a hotspot can MITM unencrypted
//      traffic. We use HTTPS for the live endpoints, but a misconfigured
//      override (e.g. a dev who accidentally types http://) could open
//      this path.
//
// Either way, the right fix is the same: cap response size before
// JSON.parse, and surface a clean error rather than letting Chrome OOM
// the service worker mid-request.
//
// 1 MB is a generous cap for everything we read. The largest legitimate
// payload (a saved-items list returning 50 recent saves) clocks in at
// ~30 KB. The dictionary API typically returns 5–15 KB. MyMemory single
// translations are <2 KB. A 1 MB ceiling leaves >40× headroom and still
// stops a runaway response immediately.

const DEFAULT_MAX_BYTES = 1_000_000;

export class JsonTooLargeError extends Error {
  bytes: number;
  constructor(bytes: number, max: number) {
    super(`Response body too large: ${bytes} bytes (max ${max})`);
    this.bytes = bytes;
    this.name = "JsonTooLargeError";
  }
}

/**
 * Read `res` as JSON with a hard byte cap.
 *
 * Implementation: read the full body via `arrayBuffer()` so we can check
 * the byte length before invoking JSON.parse. The streaming alternative
 * (Reader + manual size accumulator) saves nothing at our scale and adds
 * meaningful complexity; we'll switch to it the day we genuinely need to
 * stream a multi-megabyte legitimate payload.
 *
 * Throws JsonTooLargeError if the body exceeds `maxBytes`. Throws
 * SyntaxError (from JSON.parse) on malformed JSON. The caller decides
 * how to surface either.
 */
export async function readBoundedJson(
  res: Response,
  maxBytes: number = DEFAULT_MAX_BYTES,
): Promise<unknown> {
  const buf = await res.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    throw new JsonTooLargeError(buf.byteLength, maxBytes);
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  return JSON.parse(text);
}
