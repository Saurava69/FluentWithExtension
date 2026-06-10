// Content script: floating "Practice" button on YouTube watch pages.
//
// YouTube is a SPA: navigating between videos doesn't trigger a full
// page load, so we observe both `popstate` and a custom `yt-navigate-finish`
// event (YT's internal nav signal) plus a fallback URL poll. Each time
// the URL changes, we re-derive the videoId from `?v=` and update the
// button's href.
//
// We mount in our own Shadow DOM so YouTube's CSS can't bleed into the
// button's styling. Distinct from src/content/index.tsx, which handles
// the selection-lookup chip; that one runs on every page, this one only
// on youtube.com/watch.
//
// Disable toggle: the user can turn this off via Options →
// "Show Practice button on YouTube". When disabled we tear the host
// down. We also listen on chrome.storage.onChanged so toggling in
// Options takes effect on open YouTube tabs without a reload.

import themeCss from "../content/theme.css?inline";
import { getSettings } from "@/lib/storage";
import type { ExtSettings } from "@/lib/types";
import { getYoutubeId } from "@/lib/youtubeId";

const HOST_ID = "fluentwith-yt-button-host";
const ENV_BASE = (import.meta.env.VITE_FLUENTWITH_API_BASE as string | undefined) || "https://fluentwith.com";

interface Mount {
  host: HTMLDivElement;
  shadow: ShadowRoot;
  link: HTMLAnchorElement;
}

function mount(): Mount {
  // Idempotent - dev rebuilds re-inject this module, and we don't want
  // duplicate buttons.
  document.getElementById(HOST_ID)?.remove();

  const host = document.createElement("div");
  host.id = HOST_ID;
  // Fixed-position floating button above bottom-right. z-index well below
  // YouTube's modal layer so we don't cover dialogs.
  host.style.cssText =
    "all: initial; position: fixed; bottom: 88px; right: 16px; z-index: 9000; pointer-events: none;";
  document.documentElement.appendChild(host);

  // Closed shadow root — the YouTube page (or another extension running
  // on YouTube) can't reach into our button via host.shadowRoot. Same
  // rationale as src/content/shadow.ts.
  const shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = themeCss + `
    /* Icon-only Practice button.
     *
     * Earlier versions wrapped the icon in a coloured gradient pill with
     * a "Practice" text label. Users (rightly) flagged that the pill
     * looked like fixed page chrome bolted onto the YouTube player. We
     * dropped the pill background, the label, and the gradient so the
     * icon reads as a small unobtrusive launcher — closer to how
     * native YT player buttons feel. The link still carries title +
     * aria-label so the action is discoverable on hover and to assistive
     * tech. */
    .fw-yt-btn {
      pointer-events: auto;
      display: inline-grid;
      place-items: center;
      width: 32px;
      height: 32px;
      padding: 0;
      background: transparent;
      border: none;
      border-radius: 50%;
      text-decoration: none;
      /* Soft shadow lifts it off the dark YouTube backdrop without
       * needing a fill colour. */
      filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.35));
      transition: transform 0.12s ease, filter 0.12s ease;
      user-select: none;
      cursor: pointer;
    }
    .fw-yt-btn:hover {
      transform: translateY(-1px) scale(1.06);
      filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.45));
    }
    .fw-yt-btn[hidden] { display: none; }
    .fw-yt-btn-mark {
      width: 28px;
      height: 28px;
      display: block;
      object-fit: contain;
      border-radius: 50%;
    }
  `;
  shadow.appendChild(style);

  const link = document.createElement("a");
  link.className = "fw-yt-btn";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.hidden = true;
  // Hover-discoverable label since the button is now icon-only. The
  // assistive-tech audience gets the same string via aria-label, and
  // hovering surfaces it for sighted users.
  link.title = "Open in FluentWith — practice this video";
  link.setAttribute("aria-label", "Open in FluentWith — practice this video");
  // Use the actual extension icon (loaded via chrome.runtime.getURL)
  // so the YouTube button matches the toolbar / chip / popup mark.
  // The icon is the entire visible affordance now — no text label sits
  // next to it.
  const mark = document.createElement("img");
  mark.className = "fw-yt-btn-mark";
  mark.src = chrome.runtime.getURL("icons/32.png");
  mark.alt = "";
  mark.setAttribute("aria-hidden", "true");
  link.append(mark);
  shadow.appendChild(link);

  return { host, shadow, link };
}

function getYoutubeIdLocal(): string | null {
  // Re-exported via lib so captions.ts can use the same gate. Local
  // alias keeps the call site short.
  return getYoutubeId();
}

function refresh(m: Mount) {
  const id = getYoutubeIdLocal();
  if (!id) {
    m.link.hidden = true;
    return;
  }
  const base = ENV_BASE.replace(/\/+$/, "");
  m.link.href = `${base}/app/video?yt=${id}`;
  m.link.hidden = false;
}

function boot() {
  let m: Mount | null = null;
  let removeFullscreenListener: (() => void) | null = null;

  /** Sync the host's visibility with the browser's fullscreen state.
   *
   *  When YouTube enters fullscreen, the browser elevates `#movie_player`
   *  to the top layer; everything else, including our host, is no
   *  longer the user's focus. The Practice icon riding the corner of
   *  the page would either disappear (correct, but noisy) or — on some
   *  browsers — leak through over the video. Either way we don't want
   *  it competing with the player chrome in fullscreen.
   *
   *  Theatre mode (which YouTube emulates with CSS only — no actual
   *  fullscreen API call) is left alone: `document.fullscreenElement`
   *  is null in theatre, so the icon stays visible. That matches how
   *  YT's own corner controls behave. */
  function applyFullscreenHide() {
    if (!m) return;
    const fs = !!document.fullscreenElement;
    m.host.style.display = fs ? "none" : "";
  }

  function attach() {
    if (m) return;
    m = mount();
    refresh(m);
    applyFullscreenHide();
    let lastHref = location.href;
    function maybeRefresh() {
      if (m && location.href !== lastHref) {
        lastHref = location.href;
        refresh(m);
      }
    }
    window.addEventListener("yt-navigate-finish", () => m && refresh(m));
    window.addEventListener("popstate", maybeRefresh);
    setInterval(maybeRefresh, 800);

    // Fullscreen sync. Listener is module-global (not per-host) — we
    // attach it once and remove it in detach() so disabling the
    // setting doesn't leak listeners.
    if (!removeFullscreenListener) {
      const onFs = () => applyFullscreenHide();
      document.addEventListener("fullscreenchange", onFs);
      // Webkit prefix kept for Safari parity even though MV3 is
      // Chromium-only today; harmless if unsupported.
      document.addEventListener("webkitfullscreenchange", onFs as EventListener);
      removeFullscreenListener = () => {
        document.removeEventListener("fullscreenchange", onFs);
        document.removeEventListener("webkitfullscreenchange", onFs as EventListener);
      };
    }
  }

  function detach() {
    if (!m) return;
    document.getElementById(HOST_ID)?.remove();
    m = null;
    removeFullscreenListener?.();
    removeFullscreenListener = null;
  }

  // Initial decision based on saved setting. Default true preserves
  // the prior behavior for users on a fresh install.
  void getSettings().then((s) => {
    if (s.enableYoutubeButton !== false) attach();
  });

  // Live-update when the user toggles the setting from Options.
  // Re-mount or tear down on the spot — no reload needed.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.settings) return;
    const next = changes.settings.newValue as Partial<ExtSettings> | undefined;
    if (!next) return;
    if (next.enableYoutubeButton === false) detach();
    else if (next.enableYoutubeButton === true) attach();
  });
}

boot();
