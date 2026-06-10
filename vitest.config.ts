// Vitest configuration for the extension's unit tests.
//
// We use happy-dom (lighter than jsdom; sufficient for everything we
// test — selection events, shadow DOM, DOM rendering, fetch). Tests
// import the same source modules as the build, so the path alias
// matches vite.config.ts.
//
// Coverage runs via @vitest/coverage-v8 — opt-in with `npm run test:coverage`
// since v8 instrumentation slows the run noticeably.

import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "happy-dom",
    // Chrome API + DOMRect + crypto.subtle live behind setup.ts so
    // every test file inherits them without a per-file boilerplate.
    setupFiles: ["./tests/setup.ts"],
    // Match every *.test.ts(x) under tests/ — keeps the unit-test
    // directory tree separate from the production source.
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    // Inline `?inline` CSS imports otherwise blow up the SSR-style
    // resolver. happy-dom doesn't actually parse the CSS; we just
    // need the module to resolve to a string.
    server: {
      deps: {
        inline: [/.+\?inline$/],
      },
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.d.ts",
        "src/**/index.tsx",
        "src/popup/**",
        "src/options/**",
      ],
    },
  },
});
