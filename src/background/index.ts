// Service worker entry. CRXJS picks this up via manifest.background.
//
// MV3 SWs sleep aggressively; we don't keep state in module-scope beyond
// short-lived fetch caches because Chrome can wake/kill us between calls.
// All persistent state lives in chrome.storage.local.

import "./router";

// Open the options page on first install so users can paste their token
// without going looking. Skipped on browser update.
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    void chrome.runtime.openOptionsPage().catch(() => {
      // Silently swallow - the popup also exposes a link.
    });
  }
});
