// Vite + CRXJS configuration for the FluentWith extension.
//
// CRXJS reads a manifest at build time, walks its content_scripts /
// background / popup / options entries, and bundles them into MV3-shaped
// outputs in `dist/`. We add the React plugin for the popup/options/content
// surfaces and a path alias so imports look like the Next.js side.
//
// Two build profiles:
//   `vite build`              — production. Uses manifest.json (no
//                                localhost, no debug flag); no source-
//                                maps; minified; this is the zip you
//                                upload to the Chrome Web Store.
//   `vite build --mode development` — dev. Uses manifest.dev.json
//                                (adds localhost host_permission +
//                                "(Dev)" name suffix) and emits source-
//                                maps so DevTools is useful.

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { crx } from "@crxjs/vite-plugin";
import { fileURLToPath } from "node:url";
import prodManifest from "./manifest.json" with { type: "json" };
import devManifest from "./manifest.dev.json" with { type: "json" };

export default defineConfig(({ mode }) => {
  const isDev = mode === "development";
  // Pick the matching manifest variant. We keep two checked-in files
  // (rather than mutating one at build time) so the canonical manifest
  // anyone reviews is exactly what ships to the store, byte-for-byte.
  const manifest = isDev ? devManifest : prodManifest;
  return {
    plugins: [react(), crx({ manifest })],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    define: {
      // Inject NODE_ENV so any `process.env.NODE_ENV` reachable through
      // dependencies (React, etc.) tree-shakes to "production" in the
      // store build. Without this, dev warnings ride along.
      "process.env.NODE_ENV": JSON.stringify(isDev ? "development" : "production"),
    },
    build: {
      target: "es2022",
      // Source maps are useful in dev (Chrome DevTools attaches them
      // automatically when you load unpacked) but reviewers occasionally
      // raise eyebrows when they ship in the production zip. They also
      // bloat the bundle size for no end-user benefit. Off in prod.
      sourcemap: isDev,
      minify: isDev ? false : "esbuild",
      // CRXJS handles the rollup outputs; we just lift the size warning
      // ceiling because the popup bundle ships React.
      chunkSizeWarningLimit: 1024,
    },
    // Strip console.log / console.warn / console.debug from the prod
    // bundle. Reviewers don't ban console output, but a clean bundle
    // looks more polished and avoids leaking diagnostic strings (e.g.
    // local file paths) into the listing's runtime. We keep
    // console.error so genuine failures still show up in the user's
    // DevTools if they file a support request. esbuild handles this
    // via `pure` for global calls + `drop` for statements.
    esbuild: isDev
      ? undefined
      : {
          drop: ["debugger"],
          pure: ["console.log", "console.warn", "console.debug", "console.info"],
        },
    server: {
      port: 5173,
      strictPort: true,
      hmr: { port: 5173 },
    },
  };
});
