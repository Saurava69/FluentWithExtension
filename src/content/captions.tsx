// Content script: click-any-word-in-a-caption to look it up, plus a
// small "explain this caption" AI icon at the top-right of the cue.
//
// Runs on every supported video site (see src/lib/playerAdapters). The
// per-site differences — caption selectors, video element finder,
// player container, "jump back" URL convention, metadata scraping —
// live in the adapter registry. This file is site-agnostic.
//
// Flow on a click inside a caption:
//
//   - The whole caption shows a pointer cursor on hover so users
//     understand it's interactive.
//   - If the click landed on a WORD: the popover opens on the Meaning
//     tab with a word-kind selection (definition / translation /
//     explain / save).
//   - If the click landed on the WHITESPACE between words (gap): the
//     popover opens on the Translate tab with a sentence-kind
//     selection of the whole cue. (Saves a hover-target for the user
//     who wants the cue's meaning rather than a per-word lookup.)
//   - The small AI icon at the top-right of the cue does the same
//     thing as a gap-click: opens the cue in Translate-first mode.
//
// In all cases:
//   - the video pauses (only if it was playing)
//   - the popover renders immediately (no chip step)
//   - on close (Esc / outside-click / save), if WE paused the video we
//     resume it; otherwise we leave it paused.
//
// Why two host elements:
//   - HOST_ID hosts the React tree that renders the popover + toast.
//     Lives in our shadow root.
//   - The AI icon is appended directly into YT/Netflix/etc.'s caption
//     window so it moves with the caption. Each icon is a plain DOM
//     element — no shadow root — because being inside the caption
//     window is the whole point.

import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { mountShadow, type ShadowMount } from "./shadow";
import { Popover, type PopoverSourceOverride } from "./Popover";
import type { SelectionEvent } from "./Selection";
import { getSettings } from "@/lib/storage";
import {
  DEFAULT_CONTENT_SETTINGS,
  DEFAULT_SETTINGS,
  toContentSettings,
  type ContentSettings,
  type ExtSettings,
  type ExtensionSavePayload,
} from "@/lib/types";
import { pickAdapter, type PlayerAdapter, type PlayerSaveContext } from "@/lib/playerAdapters";

const HOST_ID = "fluentwith-captions-host";
const CURSOR_STYLE_ID = "fluentwith-captions-cursor-style";

// Word characters: Unicode letters/digits + intra-word ' and -. Captions
// don't use other word-internal punctuation in practice.
const WORD_RE = /[\p{L}\p{N}'\-]/u;

// Per-click frozen state. We capture everything we need at click-time so
// that the player's caption renderer can swap the DOM however it likes;
// our popover never reads the live caption DOM after the click.
interface CaptionClick {
  /** SelectionEvent (word- or sentence-kind) the popover consumes. */
  selection: SelectionEvent;
  /** What we hand to <Popover> as `sourceOverride`. */
  override: PopoverSourceOverride;
  /** Was the video playing the instant the user clicked? Determines
   *  whether we resume on popover close. We only auto-resume if WE
   *  paused it for the lookup — if the user had already paused the
   *  video themselves and was reading the cue at their own pace,
   *  resuming on close would override their explicit intent. */
  wasPlayingBeforeClick: boolean;
  /** Forced initial tab. "meaning" for word clicks; "translate" for
   *  cue-level (gap-click + AI icon) so the user sees translation
   *  first. Unset = popover uses its kind-based default. */
  defaultTab?: "meaning" | "translate" | "explain";
}

interface CaptionsCarrier {
  mount: ShadowMount;
  root: Root;
  /** Latest click; null when the popover is closed. */
  click: CaptionClick | null;
  /** Setter the React tree calls when it wants to close itself. Wired
   *  during the first render. */
  setClick: ((c: CaptionClick | null) => void) | null;
}

function injectCaptionCursorStyle(adapter: PlayerAdapter): void {
  // The whole caption reads as clickable. Earlier revisions set
  // `cursor: text` for per-word selection; the user feedback was that
  // it felt like a text-edit affordance, not a click-to-look-up one.
  // Pointer cursor + the AI icon at the top-right makes the
  // "interactive caption" intent obvious.
  const existing = document.getElementById(CURSOR_STYLE_ID);
  if (existing) existing.remove();
  const s = document.createElement("style");
  s.id = CURSOR_STYLE_ID;
  s.textContent =
    `${adapter.captionSegmentSelector}{cursor:pointer!important;}` +
    `${adapter.captionWindowSelector}{cursor:pointer!important;}`;
  document.documentElement.appendChild(s);
}

function removeCaptionCursorStyle(): void {
  document.getElementById(CURSOR_STYLE_ID)?.remove();
}

/** Try the modern caretPositionFromPoint first, fall back to the
 *  Webkit caretRangeFromPoint that Chrome still ships. Returns the text
 *  node + offset under the pointer, or null. */
function caretFromPoint(x: number, y: number): { node: Text; offset: number } | null {
  type Doc = Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const d = document as Doc;
  if (typeof d.caretPositionFromPoint === "function") {
    const pos = d.caretPositionFromPoint(x, y);
    if (pos && pos.offsetNode.nodeType === Node.TEXT_NODE) {
      return { node: pos.offsetNode as Text, offset: pos.offset };
    }
  }
  if (typeof d.caretRangeFromPoint === "function") {
    const r = d.caretRangeFromPoint(x, y);
    if (r && r.startContainer.nodeType === Node.TEXT_NODE) {
      return { node: r.startContainer as Text, offset: r.startOffset };
    }
  }
  return null;
}

/** Walk left+right from `offset` inside `text` to find the word
 *  boundaries. Returns the word and its [start, end) offsets, or null
 *  when the click landed on whitespace/punctuation (a "gap click"). */
function wordAtOffset(text: string, offset: number): { word: string; start: number; end: number } | null {
  if (text.length === 0) return null;
  let i = Math.min(offset, text.length - 1);
  if (i < 0) return null;
  if (!WORD_RE.test(text[i]!)) {
    if (offset > 0 && WORD_RE.test(text[offset - 1]!)) {
      i = offset - 1;
    } else {
      return null;
    }
  }
  let start = i;
  while (start > 0 && WORD_RE.test(text[start - 1]!)) start--;
  let end = i + 1;
  while (end < text.length && WORD_RE.test(text[end]!)) end++;
  while (start < end && (text[start] === "'" || text[start] === "-")) start++;
  while (end > start && (text[end - 1] === "'" || text[end - 1] === "-")) end--;
  if (end <= start) return null;
  return { word: text.slice(start, end), start, end };
}

/** Pull the cue text the user clicked. Different sites split a single
 *  cue across multiple span/div siblings; we read the parent's
 *  textContent which gives us the whole cue. */
function extractCueText(segment: Element): string {
  const parent = segment.parentElement ?? segment;
  return (parent.textContent ?? segment.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Build a SelectionEvent for the clicked word. We compute a Range over
 *  the [start, end) of the word so we get a real bounding rect — the
 *  popover uses pageRect to anchor itself. */
function buildWordClick(
  adapter: PlayerAdapter,
  segment: Element,
  textNode: Text,
  start: number,
  end: number,
  word: string,
  ctx: PlayerSaveContext,
  wasPlayingBeforeClick: boolean,
): CaptionClick | null {
  const range = document.createRange();
  try {
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
  } catch {
    return null;
  }
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;

  const sx = window.scrollX;
  const sy = window.scrollY;
  const pageRect = {
    left: rect.left + sx,
    top: rect.top + sy,
    right: rect.right + sx,
    bottom: rect.bottom + sy,
    width: rect.width,
    height: rect.height,
  };

  const cueText = extractCueText(segment);
  const selection: SelectionEvent = {
    kind: "word",
    text: word,
    rect,
    pageRect,
    contextSentence: cueText,
  };

  return { selection, override: buildOverride(adapter, ctx, cueText), wasPlayingBeforeClick };
}

/** Build a sentence-kind CaptionClick for the *whole current cue*.
 *  Used by gap-clicks and the AI-icon click. Synthesises a
 *  SelectionEvent whose text IS the cue, sets defaultTab="translate"
 *  so the popover lands on the Translate tab. */
function buildCueClick(
  adapter: PlayerAdapter,
  ctx: PlayerSaveContext,
  wasPlayingBeforeClick: boolean,
  anchor: { x: number; y: number } | null,
): CaptionClick | null {
  const cueText = getCurrentCueText(adapter);
  if (!cueText) return null;

  // Anchor the popover at the click coordinate when we have one
  // (gap-click), or at the centre of the caption window for the AI
  // icon (no click coord). The popover's clamp logic handles
  // viewport overflow.
  let cx: number;
  let cy: number;
  if (anchor) {
    cx = anchor.x;
    cy = anchor.y;
  } else {
    const win = document.querySelector<HTMLElement>(adapter.captionWindowSelector);
    const r = win?.getBoundingClientRect();
    cx = r ? r.left + r.width / 2 : window.innerWidth / 2;
    cy = r ? r.top : window.innerHeight / 2;
  }
  const sx = window.scrollX;
  const sy = window.scrollY;
  const pageRect = {
    left: cx + sx,
    top: cy + sy,
    right: cx + sx,
    bottom: cy + sy,
    width: 0,
    height: 0,
  };
  const rect = new DOMRect(cx, cy, 0, 0);
  const text = cueText.slice(0, 600);

  const selection: SelectionEvent = {
    kind: "sentence",
    text,
    rect,
    pageRect,
    contextSentence: text,
  };

  return {
    selection,
    override: buildOverride(adapter, ctx, text),
    wasPlayingBeforeClick,
    defaultTab: "translate",
  };
}

/** Shared: SaveContext + cue → PopoverSourceOverride. */
function buildOverride(adapter: PlayerAdapter, ctx: PlayerSaveContext, cueText: string): PopoverSourceOverride {
  // videoMetadata is what the server stores in the existing `note`
  // JSON blob. videoId may be null on sites where we couldn't extract
  // a stable one — in that case we omit the field so the server's
  // optional-zod check passes. Otherwise the validator would reject
  // null where it expects an 11-char string (YT shape).
  const videoMetadata: NonNullable<ExtensionSavePayload["videoMetadata"]> | null = ctx.videoId
    ? {
        videoId: ctx.videoId,
        timestampSec: ctx.timestampSec,
        ...(ctx.videoTitle ? { videoTitle: ctx.videoTitle } : {}),
        ...(ctx.channelName ? { channelName: ctx.channelName } : {}),
      }
    : null;

  // Best-effort title for the popover header / save record. Adapter's
  // scrape wins; document.title is the fallback (most sites stuff the
  // video title into <title>). We prefer adapter's videoTitle because
  // document.title often has " | Netflix" / " | Disney+" suffixes.
  const title = ctx.videoTitle || document.title;

  return {
    url: ctx.sourceUrl,
    title,
    contextSentence: cueText,
    ...(videoMetadata ? { videoMetadata } : {}),
  };
}

/** Pull whatever cue text is currently rendered, joined and de-duped.
 *  Some players (YouTube) split a multi-line cue across multiple
 *  parents; others (Netflix) put each line in its own container. We
 *  group by parent line so a single cue split across multiple
 *  segments reads as one sentence rather than getting word-doubled. */
function getCurrentCueText(adapter: PlayerAdapter): string {
  const segs = document.querySelectorAll<HTMLElement>(adapter.captionSegmentSelector);
  if (segs.length === 0) return "";
  const lines = new Map<HTMLElement, string>();
  for (const s of Array.from(segs)) {
    const line = (s.parentElement as HTMLElement | null) ?? s;
    const prev = lines.get(line) ?? "";
    lines.set(line, (prev + " " + (s.textContent ?? "")).trim());
  }
  return Array.from(lines.values()).join(" ").replace(/\s+/g, " ").trim();
}

function CaptionOverlay({ carrier, getAdapter }: { carrier: CaptionsCarrier; getAdapter: () => PlayerAdapter | null }) {
  const [click, setClick] = useState<CaptionClick | null>(null);
  // Content scripts only need to know IF a token is present, not the
  // value itself — keep the raw token out of this React tree.
  const [settings, setSettings] = useState<ContentSettings>(DEFAULT_CONTENT_SETTINGS);
  const [toast, setToast] = useState<{ msg: string; key: number } | null>(null);

  // Resume the video on close iff WE paused it for the lookup. The
  // boot-side captured `wasPlayingBeforeClick` at click-time so we can
  // tell the difference between "user paused themselves, then opened
  // a lookup" (don't resume) and "user clicked while playing" (resume
  // when popover closes).
  function closeAndMaybeResume(c: CaptionClick | null) {
    if (c?.wasPlayingBeforeClick) {
      const a = getAdapter();
      const v = a?.findVideo();
      try { void v?.play(); } catch { /* autoplay/ad states may reject */ }
    }
    setClick(null);
  }

  useEffect(() => {
    carrier.setClick = (c) => setClick(c);
    return () => {
      carrier.setClick = null;
    };
  }, [carrier]);

  useEffect(() => {
    // Project full settings → ContentSettings at the storage boundary so
    // the raw token never enters this React tree.
    void getSettings().then((s) => setSettings(toContentSettings(s)));
    function onChange(changes: { [k: string]: chrome.storage.StorageChange }, area: chrome.storage.AreaName) {
      if (area !== "local" || !changes.settings) return;
      const next = changes.settings.newValue as Partial<ExtSettings> | undefined;
      if (!next) return;
      const merged: ExtSettings = { ...DEFAULT_SETTINGS, ...next };
      setSettings(toContentSettings(merged));
    }
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  useEffect(() => {
    if (!click) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === "Escape") closeAndMaybeResume(click);
    }
    function onDocPointer(e: PointerEvent) {
      if (carrier.mount.isOwnNode(e.target as Node | null)) return;
      closeAndMaybeResume(click);
    }
    document.addEventListener("keydown", onEsc, true);
    const id = window.setTimeout(() => {
      document.addEventListener("pointerdown", onDocPointer, true);
    }, 0);
    return () => {
      document.removeEventListener("keydown", onEsc, true);
      document.removeEventListener("pointerdown", onDocPointer, true);
      window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [click, carrier]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(id);
  }, [toast]);

  const popoverSelection = useMemo(() => click?.selection, [click]);
  const popoverOverride = useMemo(() => click?.override, [click]);

  return (
    <>
      {click && popoverSelection && popoverOverride && (
        <Popover
          selection={popoverSelection}
          settings={settings}
          sourceOverride={popoverOverride}
          defaultTab={click.defaultTab}
          onClose={() => closeAndMaybeResume(click)}
          onToast={(msg) => setToast({ msg, key: Date.now() })}
        />
      )}
      {toast && (
        <div
          key={toast.key}
          className="fw-toast"
          style={{ left: "50%", bottom: 24, transform: "translateX(-50%)" }}
          role="status"
        >
          {toast.msg}
        </div>
      )}
    </>
  );
}

const AI_ICON_CLASS = "fw-ai-icon";
const AI_ICON_STYLE_ID = "fluentwith-ai-icon-style";

/** The AI icon mounted at the top-right of the active caption window.
 *
 *  Earlier revisions used a fixed-position pill with a label, then a
 *  glowing coloured dot. The dot read as a UI artefact rather than as
 *  "AI". This version uses the actual FluentWith logo glyph, sized
 *  small (16px) so it doesn't compete with the caption text. The
 *  small white circular backing keeps the colourful logo readable
 *  against bright captions; on dark captions it doubles as a soft
 *  ambient glow. Hover scales it up slightly + sharpens the shadow. */
function injectAiIconStyle(): void {
  if (document.getElementById(AI_ICON_STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = AI_ICON_STYLE_ID;
  // The icon lives inside the player's caption-window (which is a
  // page-DOM node, NOT our shadow root) so styles must use
  // `!important` to beat aggressive site CSS.
  //
  // Why we tuck the icon INSIDE the caption box (top:4 / right:4)
  // rather than letting it bleed outside the corner: many players
  // (Netflix, Hotstar, Prime Video) wrap the caption in an ancestor
  // with `overflow: hidden` to constrain the cue rendering. A
  // top:-10/right:-10 position used to clip the icon by ~half on
  // those sites — only the bottom-left of the logo was visible. By
  // sitting just inside the corner instead we render a full circle
  // every time. The trade-off is a tiny overlap with the leading
  // edge of the caption text on cues that fill the whole box; a
  // small backing radius and a faint divider keep the icon legible
  // there too.
  s.textContent = `
    .${AI_ICON_CLASS} {
      position: absolute !important;
      top: 4px !important;
      right: 4px !important;
      width: 22px !important;
      height: 22px !important;
      padding: 3px !important;
      margin: 0 !important;
      border: none !important;
      border-radius: 50% !important;
      background: rgba(255, 255, 255, 0.95) !important;
      box-shadow:
        0 0 0 1.5px rgba(0, 0, 0, 0.55),
        0 2px 8px rgba(0, 0, 0, 0.45) !important;
      cursor: pointer !important;
      z-index: 2147483647 !important;
      pointer-events: auto !important;
      display: grid !important;
      place-items: center !important;
      transition: transform 0.18s ease, box-shadow 0.18s ease !important;
    }
    .${AI_ICON_CLASS}:hover {
      transform: scale(1.18) !important;
      box-shadow:
        0 0 0 1.5px rgba(0, 0, 0, 0.65),
        0 4px 14px rgba(27, 164, 223, 0.55) !important;
    }
    .${AI_ICON_CLASS} > img {
      width: 100% !important;
      height: 100% !important;
      display: block !important;
      object-fit: contain !important;
      pointer-events: none !important;
    }
  `;
  document.documentElement.appendChild(s);
}

function removeAiIconStyle(): void {
  document.getElementById(AI_ICON_STYLE_ID)?.remove();
}

function makeAiIcon(adapter: PlayerAdapter, carrier: CaptionsCarrier): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = AI_ICON_CLASS;
  btn.title = "Translate this caption (FluentWith)";
  btn.setAttribute("aria-label", "Translate this caption with FluentWith");
  // The icon image — the actual FluentWith logo at small size. Loaded
  // via chrome.runtime.getURL so the bytes come from the extension
  // package, not the site. Declared in manifest's
  // web_accessible_resources so the page can resolve it.
  const img = document.createElement("img");
  img.src = chrome.runtime.getURL("icons/32.png");
  img.alt = "";
  img.setAttribute("aria-hidden", "true");
  btn.appendChild(img);

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const ctx = adapter.buildSaveContext();
    if (!ctx) return;
    const video = adapter.findVideo();
    const wasPlayingBeforeClick = !!video && !video.paused && !video.ended;
    try { video?.pause(); } catch { /* ad/autoplay state */ }
    const click = buildCueClick(adapter, ctx, wasPlayingBeforeClick, null);
    if (!click) return;
    carrier.setClick?.(click);
  });
  return btn;
}

interface IconManager {
  detach(): void;
}

/** Mount + maintain AI icons inside every active caption window. */
function attachAiIcons(adapter: PlayerAdapter, carrier: CaptionsCarrier): IconManager {
  injectAiIconStyle();

  function ensureCaptionWindowIsPositioned(win: HTMLElement): void {
    // Caption windows are typically `position: absolute` already; on
    // some skins they're static, in which case our absolutely-
    // positioned icon would escape the box. Force a positioned
    // ancestor when needed without overriding an explicit value.
    const cs = window.getComputedStyle(win);
    if (cs.position === "static") {
      win.style.position = "relative";
    }
  }

  function ensureIconIn(win: HTMLElement): void {
    if (win.querySelector(`.${AI_ICON_CLASS}`)) return;
    ensureCaptionWindowIsPositioned(win);
    win.appendChild(makeAiIcon(adapter, carrier));
  }

  function syncAllWindows(): void {
    const wins = document.querySelectorAll<HTMLElement>(adapter.captionWindowSelector);
    wins.forEach(ensureIconIn);
  }

  syncAllWindows();

  const player = adapter.findPlayerContainer();
  const obs = new MutationObserver(() => {
    syncAllWindows();
  });
  obs.observe(player, { childList: true, subtree: true });

  return {
    detach() {
      obs.disconnect();
      document.querySelectorAll(`.${AI_ICON_CLASS}`).forEach((d) => d.remove());
      removeAiIconStyle();
    },
  };
}

function boot(): void {
  let carrier: CaptionsCarrier | null = null;
  let removeClickHandler: (() => void) | null = null;
  let iconManager: IconManager | null = null;
  // Boot-side settings holder; only reads enableYoutubeCaption* flags.
  // ContentSettings (no raw token) is sufficient and keeps the token
  // out of this content-script closure. Updates from
  // chrome.storage.onChanged are projected through toContentSettings.
  let lastSettings: ContentSettings = DEFAULT_CONTENT_SETTINGS;
  // Active adapter for the current page. Re-derived on every URL
  // change. CaptionOverlay reads it via `getAdapter` so the resume-
  // on-close path always asks the *current* adapter for the video
  // element rather than holding a stale reference.
  let activeAdapter: PlayerAdapter | null = null;

  function attach(): void {
    const adapter = pickAdapter();
    if (!adapter) return;
    activeAdapter = adapter;

    if (!carrier) {
      const mount = mountShadow(HOST_ID);
      const root = createRoot(mount.reactRoot);
      const c: CaptionsCarrier = { mount, root, click: null, setClick: null };
      carrier = c;
      root.render(
        <StrictMode>
          <CaptionOverlay carrier={c} getAdapter={() => activeAdapter} />
        </StrictMode>,
      );
    }

    if (lastSettings.enableYoutubeCaptionLookup !== false) {
      injectCaptionCursorStyle(adapter);
      if (!removeClickHandler) {
        const onClick = makeCaptionClickHandler(
          () => carrier,
          () => activeAdapter,
        );
        document.documentElement.addEventListener("click", onClick, true);
        removeClickHandler = () => document.documentElement.removeEventListener("click", onClick, true);
      }
    } else {
      if (removeClickHandler) {
        removeClickHandler();
        removeClickHandler = null;
      }
      removeCaptionCursorStyle();
    }

    if (lastSettings.enableYoutubeCaptionExplain !== false) {
      // If the adapter changed we rebuild the icon manager so the
      // observer attaches to the right player container and uses the
      // right caption-window selector.
      iconManager?.detach();
      if (carrier) iconManager = attachAiIcons(adapter, carrier);
    } else {
      iconManager?.detach();
      iconManager = null;
    }
  }

  function detach(): void {
    if (removeClickHandler) {
      removeClickHandler();
      removeClickHandler = null;
    }
    iconManager?.detach();
    iconManager = null;
    if (carrier) {
      try { carrier.root.unmount(); } catch { /* shadow may be gone */ }
      carrier = null;
    }
    document.getElementById(HOST_ID)?.remove();
    removeCaptionCursorStyle();
    activeAdapter = null;
  }

  // SPA navigation. Each supported site is a SPA. Re-evaluate on URL
  // changes (popstate + YouTube's yt-navigate-finish + a polling
  // fallback that catches the rest).
  let lastHref = location.href;
  function maybeRefresh(): void {
    if (location.href === lastHref) return;
    lastHref = location.href;
    if (pickAdapter()) attach();
    else detach();
  }
  window.addEventListener("yt-navigate-finish", maybeRefresh);
  window.addEventListener("popstate", maybeRefresh);
  setInterval(maybeRefresh, 800);

  void getSettings().then((s) => {
    lastSettings = toContentSettings(s);
    if (lastSettings.enableYoutubeCaptionLookup !== false || lastSettings.enableYoutubeCaptionExplain !== false) {
      attach();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.settings) return;
    const next = changes.settings.newValue as Partial<ExtSettings> | undefined;
    if (!next) return;
    // Project to ContentSettings so the token in the change payload
    // never lands in this closure.
    const merged: ExtSettings = { ...DEFAULT_SETTINGS, ...next };
    lastSettings = toContentSettings(merged);
    const anyEnabled =
      lastSettings.enableYoutubeCaptionLookup !== false ||
      lastSettings.enableYoutubeCaptionExplain !== false;
    if (!anyEnabled) {
      detach();
    } else if (pickAdapter()) {
      attach();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (!pickAdapter()) return;
    if (!document.getElementById(HOST_ID)) {
      detach();
      attach();
    }
  });
}

/** Factory for the delegated click handler. Pulled out of attach() so
 *  the listener has a stable identity (we add and remove the same
 *  function reference) and so it reads the *current* carrier +
 *  adapter every call rather than capturing them at attach time. */
function makeCaptionClickHandler(
  getCarrier: () => CaptionsCarrier | null,
  getAdapter: () => PlayerAdapter | null,
): (e: MouseEvent) => void {
  return function onClick(e: MouseEvent): void {
    const c = getCarrier();
    const adapter = getAdapter();
    if (!c || !adapter) return;
    if (c.mount.isOwnNode(e.target as Node | null)) return;

    const target = e.target as Element | null;
    // Match clicks on the segment OR the surrounding caption window.
    // Some sites (Vimeo) put padding on the window so a click between
    // word boundaries hits the window, not a segment. We accept both
    // and let the word-vs-gap branch decide the action.
    const segment =
      target?.closest?.(adapter.captionSegmentSelector) ??
      target?.closest?.(adapter.captionWindowSelector);
    if (!segment) return;

    e.preventDefault();
    e.stopPropagation();

    const ctx = adapter.buildSaveContext();
    if (!ctx) return;

    const video = adapter.findVideo();
    const wasPlayingBeforeClick = !!video && !video.paused && !video.ended;
    try { video?.pause(); } catch { /* autoplay/ad states may reject */ }

    // Word-vs-gap branch. Word at caret → per-word lookup (Meaning
    // tab default). Gap (whitespace / punctuation between words) →
    // whole-cue Translate-first popover.
    const caret = caretFromPoint(e.clientX, e.clientY);
    let click: CaptionClick | null = null;
    if (caret) {
      const wordHit = wordAtOffset(caret.node.data, caret.offset);
      if (wordHit) {
        // We need a real .captionSegmentSelector element for the
        // word-click rect math. If `segment` is the window, find an
        // inner segment.
        const innerSeg =
          segment.matches(adapter.captionSegmentSelector)
            ? segment
            : segment.querySelector(adapter.captionSegmentSelector) ?? segment;
        click = buildWordClick(
          adapter,
          innerSeg,
          caret.node,
          wordHit.start,
          wordHit.end,
          wordHit.word,
          ctx,
          wasPlayingBeforeClick,
        );
      }
    }
    if (!click) {
      // Gap-click fallback: open Translate-first cue popover anchored
      // at the click coordinate.
      click = buildCueClick(adapter, ctx, wasPlayingBeforeClick, { x: e.clientX, y: e.clientY });
    }
    if (!click) return;
    c.setClick?.(click);
  };
}

boot();
