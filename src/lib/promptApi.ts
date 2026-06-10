// Chrome built-in Prompt API integration.
//
// Lives in window contexts only - the API surfaces as `LanguageModel`
// (Chrome 138+) or `window.ai.languageModel` (older preview shape). We
// feature-detect both and return null for the entire module if neither is
// present, which the popover uses to hide the Explain tab.
//
// The "ai-built-in" Origin Trial / chrome://flags requirement is a moving
// target. We don't try to detect or surface that here; if the API isn't
// callable, the tab vanishes silently. The README documents how users can
// enable it.

// Note: `@types/dom-chromium-ai` provides the global `LanguageModel`
// declaration. We don't redeclare it here.

const SYSTEM_PROMPT =
  "You are a friendly English tutor for non-native speakers. " +
  "Explain words and sentences in plain English, no longer than two sentences. " +
  "Avoid jargon. If the input is a single word, give the meaning + a tiny example. " +
  "If it is a sentence, paraphrase it simply.";

interface PromptSession {
  promptStreaming(input: string): AsyncIterable<string> | ReadableStream<string>;
  prompt(input: string): Promise<string>;
  destroy?(): void;
}

/** Options accepted by LanguageModel.create(). The shape varies across
 *  Chrome versions; we pass the union of fields that any version cares
 *  about, since extra fields are ignored by older versions. */
interface CreateOptions {
  systemPrompt?: string;
  initialPrompts?: Array<{ role: string; content: string }>;
  /** Newer Chrome 138+ API: explicit list of expected output modalities
   *  + their language codes. The browser logs a console warning when
   *  this is omitted on supported versions ("An output language should
   *  be specified to ensure optimal output quality"); future versions
   *  may make it required. */
  expectedOutputs?: Array<{ type: "text"; languageCode: string }>;
  /** Older preview shape - same intent, different field name. Sending
   *  both is harmless: each version reads what it understands and
   *  ignores the rest. */
  outputLanguage?: string;
}

interface PromptApi {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  availability?: (opts?: CreateOptions) => Promise<"unavailable" | "downloadable" | "downloading" | "available" | "no" | "readily" | "after-download">;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  capabilities?: () => Promise<{ available: "no" | "readily" | "after-download" }>;
  create(opts?: CreateOptions): Promise<PromptSession>;
}

/** Single source of truth for the create() options we attach to every
 *  session. Keeps the language-code declaration in one place; if you
 *  ever localize Explain output, this is the lever. */
const SESSION_OPTIONS: CreateOptions = {
  systemPrompt: SYSTEM_PROMPT,
  expectedOutputs: [{ type: "text", languageCode: "en" }],
  outputLanguage: "en",
};

function getApi(): PromptApi | null {
  // 1. Modern Chrome 138+: global `LanguageModel`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const modern = (globalThis as any).LanguageModel as PromptApi | undefined;
  if (modern && typeof modern.create === "function") return modern;
  // 2. Older preview: `window.ai.languageModel`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ai = (globalThis as any).ai as { languageModel?: PromptApi } | undefined;
  if (ai?.languageModel && typeof ai.languageModel.create === "function") {
    return ai.languageModel;
  }
  return null;
}

export async function explainSimplyAvailable(): Promise<boolean> {
  const api = getApi();
  if (!api) return false;
  try {
    if (typeof api.availability === "function") {
      // Pass the same expectedOutputs we'll use at create() time. Some
      // Chrome versions report "downloadable" for the bare probe but
      // "unavailable" for English specifically (or vice versa for an
      // ineligible device). Probing with the real options gives the
      // honest answer for the actual call we'll make.
      const a = await api.availability(SESSION_OPTIONS);
      // "available" / "readily" -> ready right now.
      // "downloadable" / "after-download" / "downloading" -> usable but
      // first call may be slow; we still consider it available.
      return a === "available" || a === "readily" || a === "downloadable" || a === "after-download" || a === "downloading";
    }
    if (typeof api.capabilities === "function") {
      const c = await api.capabilities();
      return c.available !== "no";
    }
    // No probe method? Assume usable; the create() call itself will throw
    // if it isn't.
    return true;
  } catch {
    return false;
  }
}

interface ExplainParams {
  text: string;
  /** For single-word selections: the surrounding sentence (helps the
   *  model disambiguate). */
  contextSentence?: string;
  kind: "word" | "sentence";
}

/** Streams plain-English explanation tokens. The popover concatenates
 *  them. Throws if the API is unavailable - call explainSimplyAvailable()
 *  first. */
export async function* explainSimplyStream(p: ExplainParams): AsyncGenerator<string, void, void> {
  const api = getApi();
  if (!api) throw new Error("Prompt API unavailable");
  const session = await api.create(SESSION_OPTIONS);
  try {
    const userPrompt = buildPrompt(p);
    const stream = session.promptStreaming(userPrompt);
    // Two stream shapes are observed in the wild: AsyncIterable<string>
    // (older), and ReadableStream<string> (newer). Handle both.
    if (isAsyncIterable<string>(stream)) {
      for await (const chunk of stream) yield chunk;
      return;
    }
    if (isReadableStream<string>(stream)) {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) return;
          if (typeof value === "string") yield value;
        }
      } finally {
        reader.releaseLock();
      }
      return;
    }
    // Last-resort fallback: non-streaming.
    const out = await session.prompt(userPrompt);
    yield out;
  } finally {
    session.destroy?.();
  }
}

/** Buffered (non-streaming) variant - convenient for callers that want
 *  the full string at once. */
export async function explainSimply(p: ExplainParams): Promise<string> {
  let acc = "";
  for await (const chunk of explainSimplyStream(p)) acc += chunk;
  return acc.trim();
}

function buildPrompt({ text, contextSentence, kind }: ExplainParams): string {
  if (kind === "word") {
    const ctx = contextSentence && contextSentence !== text
      ? `\n\nThe word appeared in this sentence: "${contextSentence}"`
      : "";
    return `Explain the word "${text}" simply, then give one short example sentence.${ctx}`;
  }
  return `Explain this sentence simply, in your own words: "${text}"`;
}

function isAsyncIterable<T>(x: unknown): x is AsyncIterable<T> {
  return !!x && typeof (x as AsyncIterable<T>)[Symbol.asyncIterator] === "function";
}

function isReadableStream<T>(x: unknown): x is ReadableStream<T> {
  return !!x && typeof (x as ReadableStream<T>).getReader === "function";
}
