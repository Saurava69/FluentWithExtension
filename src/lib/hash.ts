// Web Crypto helpers usable from any extension context (content, SW, popup).
//
// We avoid Node's `crypto` because the SW lacks it; subtle.digest is the
// portable path. Both helpers are async by definition.

export async function sha256Hex(text: string): Promise<string> {
  const buf = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return bufToHex(digest);
}

export async function sha1Hex(text: string): Promise<string> {
  const buf = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-1", buf);
  return bufToHex(digest);
}

function bufToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/** Lower-cased, whitespace-collapsed normalization for sentence headword
 *  derivation. Mirrors the spirit of the server's sentenceKey() so a
 *  sentence saved from the extension and the same sentence saved from
 *  video mode (if it ever happened) wouldn't double-up. */
export function normalizeSentence(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}
