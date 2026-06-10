# FluentWith — Browser Extension

Understand any English you read or watch on the web. Translate any
word or sentence, explain YouTube captions on-device, look up
definitions, and (optionally) save selections to your
[FluentWith](https://fluentwith.com) account for spaced-repetition
practice.

## What it does

- **Translate** any word *or full sentence* into your native language
  using MyMemory (free, no API key, 50+ languages).
- **Look up** any English word using the Free Dictionary API — meaning,
  IPA, part of speech, examples.
- **Explain simply** using Chrome's built-in on-device AI (Prompt API).
  Nothing leaves your computer for this.
- **Save** (optional, requires a FluentWith account) so the words you
  encounter while browsing flow into spaced-repetition flashcards and
  AI speaking drills at fluentwith.com.
- **Click any word in a YouTube caption** to look it up. The video
  pauses on click and the lookup popover opens immediately. Close it
  (Esc / outside-click / X) and the video resumes from where it
  paused, unless you had paused it yourself before clicking. Saved
  words link back to the exact timestamp so the SRS card can replay
  the moment you learned the word.
- **Translate the whole caption** at any time. A small AI icon (the
  FluentWith mark) sits at the top-right of the caption box; one
  click pauses the video and opens the Translate tab on the whole
  cue. Clicking on the whitespace between words inside the caption
  does the same thing, so you can always reach a translation in one
  tap. Explain (plain-English paraphrase via Chrome's on-device AI)
  is one tab over.

## Supported video sites

Caption click-to-lookup + the AI icon work on **YouTube** today
(`youtube.com`, `m.youtube.com`).

The architecture (`src/lib/playerAdapters.ts`) is adapter-shaped:
adding a new site is one new entry plus one manifest match-pattern.
Earlier branches shipped Netflix / Disney+ / Hulu / Prime Video /
Vimeo / Hotstar adapters, but each had its own quirks
(non-functional deeplinks, captions inside user-agent shadow roots,
anti-bot DOM mangling) that made the experience unreliable. Those
adapters will come back after a per-site reliability pass; for now
the extension keeps a tight scope of "YouTube, well done" rather
than "many sites, flaky".

**Sites that won't work — and why.** Some streaming services
(notably **Disney+ Hotstar**, plus a long tail of LMS / course
players like Coursera and Udemy) ship captions as native HTML5
`TextTrack` cues rendered through Shaka Player or another adapter
into the `<video>` element's user-agent shadow root. Cue text in
that mode is invisible to scripts running on the page — we can't
query it, click it, or compute a bounding rect for the AI icon.
The extension is silent on those pages.

## Install (development)

```sh
cd extension
npm install
npm run build
```

Then in Chrome:

1. Open `chrome://extensions`.
2. Toggle **Developer mode** (top-right).
3. Click **Load unpacked** and select `extension/dist`.

Open the extension's Options page (puzzle icon → FluentWith → Details →
Extension options) and paste a personal access token from your account
page at `/account/extension`.

## Connecting to FluentWith

The save flow uses a **personal access token**, not your account
cookies, so the extension never sees your login.

1. Sign into [FluentWith](https://fluentwith.com).
2. Visit `/account/extension` and click **Generate token**.
3. Copy the `flw_…` value (shown once).
4. Paste it into the extension's Options.
5. Click **Verify**. You should see your email confirmed.

Tokens are revocable from the same `/account/extension` page.

If you self-host FluentWith locally, the extension defaults to
`http://localhost:3000`. Override that in Options → API base override.
On the server side, set `EXTENSION_ALLOWED_ORIGINS` in `.env.local` to
`chrome-extension://<your-extension-id>` (find the ID at
`chrome://extensions` after loading unpacked).

## Privacy

What stays on your device:

- **Lookups** (Free Dictionary fetch) and **translations** (MyMemory)
  happen from the extension's background service worker, which sends
  only the word/sentence to those services. No FluentWith server
  involvement.
- **Explain** runs entirely on-device via Chrome's built-in AI.
- Your access token lives only in `chrome.storage.local` (not synced).

What leaves your device, and only when you click **Save**:

- The selected text.
- The surrounding sentence.
- The page URL.
- The page title.

Saved items appear in your FluentWith account, scoped to your user.

## Known limitations

- **Google Docs** renders text in a `<canvas>`, so the browser's
  selection API doesn't give us real text. The extension can't see
  what you've selected there.
- **iframes** are off in v1 (`all_frames: false`) — Gmail's compose
  window, embedded readers, etc. don't get the chip.
- **Prompt API** requires Chrome 138+ with on-device AI enabled. If
  unavailable, the Explain tab is hidden silently and the rest of the
  extension still works.
- **Native HTML5 `<track>` captions** aren't supported (see "Supported
  video sites" above). If a page uses a custom caption renderer that
  isn't in our adapter list, the AI icon won't appear; please open an
  issue with the URL and we'll add it.
- **Picture-in-picture** captions render in a separate browser
  window we can't reach; click-to-look-up only works on the main
  watch page. Theatre mode and full-screen are fine.

## Architecture

- `src/content/` — selection observer, Shadow-DOM mount, the floating
  chip and popover (used on every page).
- `src/content/youtube.ts` — small icon-only "Practice" button on YT
  watch pages that opens the video in FluentWith's video practice
  mode. Hidden in fullscreen.
- `src/content/captions.tsx` — site-agnostic caption interaction:
  click-any-word-to-look-up, AI icon for whole-cue Translate. Reads
  the per-site selectors and metadata scrapers from the adapter
  registry below.
- `src/lib/playerAdapters.ts` — registry of `PlayerAdapter` entries.
  Ships with YouTube only today; the interface is shaped so adding
  a site is one new entry plus one manifest match-pattern.
- `src/background/` — service worker that proxies network calls (Free
  Dictionary, MyMemory, FluentWith `/api/ext/*`). One place for retries
  and caching.
- `src/popup/` — toolbar action UI: recently saved, links to Options
  and the FluentWith app.
- `src/options/` — token paste/verify, behavior toggles, privacy info.
- `src/lib/` — shared types, message envelope, storage wrappers, API
  clients, the Prompt API integration.

The popover lives in a Shadow DOM mounted on `documentElement` so page
CSS can't bleed into it and SPA route changes don't unmount it.

## Building a release zip

```sh
npm run build
npm run zip
# → fluentwith-ext-1.0.0.zip
```

Upload as a GitHub release asset.
