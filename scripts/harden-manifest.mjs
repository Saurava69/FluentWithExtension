// Post-build hardening for dist/manifest.json.
//
// CRXJS auto-generates a `web_accessible_resources` block that bundles
// every JS chunk the content scripts dynamically import — including
// React, our Popover, and the theme bundle — under `matches: ["<all_urls>"]`
// with `use_dynamic_url: false`.
//
// CRXJS's MV3 content-script architecture: the manifest content_script
// is a tiny page-world loader stub, and that stub does
// `import(chrome.runtime.getURL(...))` to pull in the real chunk.
// Because the import is initiated from the **page context**, Chrome
// enforces `web_accessible_resources` against the matched URL of the
// page — meaning the chunk has to be reachable from `<all_urls>` (or
// at minimum from every site we run a content script on, which is the
// same thing). Locking the chunks to `chrome-extension://*` makes the
// loader fail with "Failed to fetch dynamically imported module".
//
// We previously also flipped `use_dynamic_url: true` to randomise the
// chunk URL per session and defeat extension fingerprinting. On at
// least one Edge build this caused
// `Denying load of … web_accessible_resources` errors on YouTube even
// after a clean reload — CRXJS's loader stub appears to embed the
// stable chunk path and Chrome's enforcement doesn't fall back to
// the dynamic mapping for that synthetic import. Rather than fork
// CRXJS, we accept the stable URLs.
//
// CWS-policy impact: stable URLs in WAR are not a reject reason on
// their own. Reviewers reject when the WAR scope is *unjustifiably
// broad*. Ours is justified — every chunk listed is something a
// content script we already have legitimately needs to load — and
// each is documented in STORE_LISTING.md.
//
// What this script does today:
//
//   - Splits icon entries (used by the chip's <img src>) from JS chunks.
//     Both groups stay on the original match set; the chunks need it for
//     the page-world loader, the icons need it because the chip mounts
//     on any page.
//   - Leaves `use_dynamic_url: false` everywhere (CRXJS's default) for
//     compatibility with the loader stub. If CRXJS ships a dynamic-url-
//     aware loader, flip the chunks block back to true.
//   - Idempotent. Safe to run twice.
//
// If CRXJS's output shape ever changes, the script logs and exits 0
// without mutating anything.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = resolve(here, "..", "dist", "manifest.json");

const ICON_PATTERN = /^icons\//;

async function main() {
  let raw;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch (err) {
    console.error(`harden-manifest: cannot read ${manifestPath}: ${err.message}`);
    console.error("Did you run `vite build` first?");
    process.exit(1);
  }

  const manifest = JSON.parse(raw);
  const war = manifest.web_accessible_resources;
  if (!Array.isArray(war) || war.length === 0) {
    console.log("harden-manifest: no web_accessible_resources to harden, skipping");
    return;
  }

  // Walk every WAR block. For each one, split resources into icons-class
  // (still `<all_urls>` so the chip <img> works on any page) and chunks-
  // class (locked to chrome-extension://* with dynamic-url on).
  const out = [];
  for (const block of war) {
    const matches = block.matches ?? [];
    const resources = block.resources ?? [];

    const icons = resources.filter((r) => ICON_PATTERN.test(r));
    const chunks = resources.filter((r) => !ICON_PATTERN.test(r));

    if (icons.length > 0) {
      // Icons keep the original page-scope (we want chip.png reachable
      // from any tab) and inherit the original block's match list. They
      // do NOT need use_dynamic_url — image URLs are not a fingerprint
      // surface anyone treats as exploitable, and a stable URL means
      // the React render path can use a constant.
      out.push({
        matches,
        resources: icons,
        use_dynamic_url: false,
      });
    }

    if (chunks.length > 0) {
      // Chunks keep the original page-scope (the content-script loader
      // runs in page-world and pulls them via chrome.runtime.getURL,
      // so they MUST be reachable from the matched URLs).
      //
      // use_dynamic_url stays false — see the file header. Dynamic
      // URLs broke the CRXJS loader stub on the user's Edge build
      // ("Denying load of …"), and stable URLs are not a CWS reject
      // reason when the WAR scope is otherwise justified.
      out.push({
        matches,
        resources: chunks,
        use_dynamic_url: false,
      });
    }
  }

  manifest.web_accessible_resources = out;

  // Pretty-print with 2-space indent (matches what Vite emits) and a
  // trailing newline so re-running the script produces a byte-identical
  // file when the input is unchanged — important for deterministic zips.
  const next = JSON.stringify(manifest, null, 2) + "\n";
  await writeFile(manifestPath, next, "utf8");

  const iconCount = out
    .filter((b) => b.resources.some((r) => ICON_PATTERN.test(r)))
    .reduce((n, b) => n + b.resources.length, 0);
  const chunkCount = out
    .filter((b) => b.resources.every((r) => !ICON_PATTERN.test(r)))
    .reduce((n, b) => n + b.resources.length, 0);
  console.log(`harden-manifest: ${iconCount} icons + ${chunkCount} JS chunks (stable URLs; CRXJS loader stub requires it)`);
}

await main();
