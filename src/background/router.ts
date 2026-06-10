// Message dispatcher for the background SW.
//
// Every cross-origin fetch lives behind one of these handlers so
// content/popup/options never have to think about CORS, the API base,
// or token retrieval - they just send a typed message.
//
// chrome.runtime.onMessage handlers MUST return `true` (or async-respond
// before returning) to keep the message channel open for an async
// response. We use the `(msg, sender, sendResponse) => {…; return true}`
// pattern; promise-returning handlers are flaky across Chrome versions.
//
// Sender validation:
// chrome.runtime.onMessage receives messages from same-extension contexts
// (content scripts, popup, options) AND - if the manifest declared
// externally_connectable - from web pages or other extensions. We do NOT
// declare externally_connectable, so by default Chrome blocks page→ext
// messages. We still validate sender.id === chrome.runtime.id as
// defense-in-depth: if a future manifest change adds externally_connectable
// (e.g. for a web companion), the SAVE/WHOAMI handlers don't become
// instantly exploitable. Cross-extension messages always have a different
// sender.id and are rejected here.

import type { ExtMessage, ExtResponse } from "@/lib/messages";
import { fetchWord } from "@/lib/dictionaryApi";
import { translate } from "@/lib/translateApi";
import { saveItem, whoami, lookupServer, FluentwithApiError } from "@/lib/api";
import { getSettings, prependRecentSave, setWhoamiCache } from "@/lib/storage";

// Per-SW-lifetime word lookup cache. Wakes/sleeps with the SW so it's
// effectively ~5min in practice; that's plenty for the "user looks up the
// same word twice in a row" path.
const wordCache = new Map<string, Awaited<ReturnType<typeof fetchWord>>>();

chrome.runtime.onMessage.addListener((msg: ExtMessage, sender, sendResponse) => {
  // Defense-in-depth: only accept messages from our own extension's
  // contexts. Messages from web pages (when externally_connectable is
  // ever added) carry sender.url + sender.origin and an undefined or
  // mismatched sender.id; messages from other extensions carry a
  // different sender.id. Either is rejected.
  if (sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: "unauthorized sender" } satisfies ExtResponse);
    return false;
  }
  void handle(msg).then(sendResponse).catch((err) => {
    console.warn("[fluentwith][bg] handler threw:", err);
    sendResponse({ ok: false, error: String(err?.message ?? err) } satisfies ExtResponse);
  });
  return true; // keep the channel open for async sendResponse
});

async function handle(msg: ExtMessage): Promise<ExtResponse> {
  switch (msg.type) {
    case "WORD_LOOKUP": {
      const key = msg.headword.trim().toLowerCase();
      if (!key) return { ok: false, error: "empty headword" };
      let snap = wordCache.get(key);
      if (snap === undefined) {
        snap = await fetchWord(key);
        wordCache.set(key, snap);
      }
      if (!snap) return { ok: false, error: "no entry found" };
      return { ok: true, snapshot: snap, source: "dictionary_api" };
    }

    case "TRANSLATE": {
      try {
        const r = await translate(msg.text, msg.targetLang);
        return { ok: true, translated: r.translated, source: "mymemory" };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "SAVE": {
      const settings = await getSettings();
      if (!settings.token) return { ok: false, error: "no token", status: 0 };
      try {
        const r = await saveItem(settings.token, msg.payload);
        await prependRecentSave(r.recent);
        return { ok: true, existed: r.existed, recent: r.recent };
      } catch (err) {
        if (err instanceof FluentwithApiError) {
          return { ok: false, error: err.message, status: err.status };
        }
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "WHOAMI": {
      const settings = await getSettings();
      if (!settings.token) {
        await setWhoamiCache(null);
        return { ok: false, error: "no token", status: 0 };
      }
      try {
        const r = await whoami(settings.token);
        await setWhoamiCache({
          email: r.email,
          name: r.name,
          mymemoryDe: r.mymemoryDe,
          checkedAt: Date.now(),
        });
        return { ok: true, email: r.email, name: r.name };
      } catch (err) {
        if (err instanceof FluentwithApiError && (err.status === 401 || err.status === 410)) {
          await setWhoamiCache(null);
        }
        if (err instanceof FluentwithApiError) {
          return { ok: false, error: err.message, status: err.status };
        }
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "EXPLAIN_FALLBACK": {
      // Used by the popover when the on-device Chrome Prompt API isn't
      // available. Hits the cheap-model server endpoint; the response
      // already encodes the explanation as a single short paragraph.
      const settings = await getSettings();
      if (!settings.token) return { ok: false, error: "no token", status: 0 };
      const text = msg.text.trim();
      if (!text) return { ok: false, error: "empty text" };
      try {
        const snap = msg.kind === "word"
          // Word "explain" reuses the same sentence prompt because the
          // server's lookupServer for "word" returns a dictionary
          // definition - which is a different shape. So even for word
          // selections, we send the surrounding sentence as the input
          // when we want a plain-English Explain. The popover passes
          // contextSentence via msg.text, so this works as-is.
          ? await lookupServer(settings.token, { kind: "sentence", text: text.slice(0, 600) })
          : await lookupServer(settings.token, { kind: "sentence", text: text.slice(0, 600) });
        if (snap.kind !== "sentence") return { ok: false, error: "unexpected response" };
        return { ok: true, explanation: snap.explanation };
      } catch (err) {
        if (err instanceof FluentwithApiError) {
          return { ok: false, error: err.message, status: err.status };
        }
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  }
}
