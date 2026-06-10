// Browser-built-in text-to-speech helper for the extension.
//
// Mirrors src/lib/utils/tts.ts on the Next.js side - kept in sync
// manually since the extension can't import from the monorepo at build
// time. If you change behavior here, change it there too (and vice
// versa). The surface is intentionally tiny so manual sync isn't
// painful.
//
// Runs in window contexts only (content script, popup, options).
// Service workers don't have speechSynthesis, so this module is never
// imported from src/background/.

export function isSupported(): boolean {
  return typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined";
}

interface SpeakOptions {
  /** BCP-47 language tag, e.g. "en-US". Defaults to "en-US". */
  lang?: string;
  /** 0.1-10, defaults to 1. */
  rate?: number;
}

export function speak(text: string, opts: SpeakOptions = {}): boolean {
  if (!isSupported()) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(trimmed);
    utter.lang = opts.lang ?? "en-US";
    utter.rate = opts.rate ?? 1;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function cancel(): void {
  if (!isSupported()) return;
  try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
}
