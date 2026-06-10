// Free Dictionary API client.
//
// Endpoint: https://api.dictionaryapi.dev/api/v2/entries/en/<word>
// Returns an array of entries; we pick the first non-empty meaning and
// flatten it into our WordSnapshot shape. 404s are common (e.g. for
// inflected forms or proper nouns) - we return null so the caller can
// fall back to "show what we have" rather than treating it as an error.

import type { WordSnapshot } from "./types";
import { readBoundedJson } from "./safeJson";

const BASE = "https://api.dictionaryapi.dev/api/v2/entries/en/";

interface RawPhonetic { text?: string; audio?: string }
interface RawDefinition { definition: string; example?: string }
interface RawMeaning { partOfSpeech: string; definitions: RawDefinition[] }
interface RawEntry { word: string; phonetics?: RawPhonetic[]; meanings?: RawMeaning[] }

export async function fetchWord(headword: string): Promise<WordSnapshot | null> {
  const word = headword.trim().toLowerCase();
  if (!word) return null;
  const url = BASE + encodeURIComponent(word);
  let res: Response;
  try {
    res = await fetch(url, { method: "GET" });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  let data: RawEntry[] | { title?: string };
  try {
    // 1 MB cap protects against a rogue/MITM/buggy upstream returning a
    // multi-megabyte body. Real dictionary entries are well under 50 KB.
    data = (await readBoundedJson(res)) as RawEntry[] | { title?: string };
  } catch {
    return null;
  }
  if (!Array.isArray(data) || data.length === 0) return null;

  // Flatten: pick the first meaning with a definition. Fall back to first
  // entry's first phonetic for IPA.
  let pos: string | undefined;
  let definition: string | undefined;
  const examples: string[] = [];
  for (const entry of data) {
    for (const m of entry.meanings ?? []) {
      for (const d of m.definitions) {
        if (!definition) {
          pos = m.partOfSpeech;
          definition = d.definition;
        }
        if (d.example && examples.length < 2) examples.push(d.example);
        if (definition && examples.length >= 2) break;
      }
      if (definition && examples.length >= 2) break;
    }
    if (definition && examples.length >= 2) break;
  }
  if (!definition) return null;

  let ipa: string | undefined;
  for (const entry of data) {
    for (const p of entry.phonetics ?? []) {
      if (p.text && p.text.trim()) {
        ipa = p.text.trim();
        break;
      }
    }
    if (ipa) break;
  }

  return {
    kind: "word",
    headword: data[0]?.word?.trim().toLowerCase() || word,
    partOfSpeech: pos,
    ipa,
    definition,
    examples,
  };
}
