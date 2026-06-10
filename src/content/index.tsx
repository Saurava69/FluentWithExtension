// Content script entrypoint.
//
// Boot order:
//   1. Mount a shadow root on documentElement.
//   2. Render a top-level <Overlay> into it.
//   3. Overlay subscribes to selection events; renders <Chip> while a
//      selection exists, swaps to <Popover> on click, dismisses on
//      outside-click / Escape.
//
// We deliberately don't hot-reload-restart on selectionchange storms;
// debouncing happens inside Selection.ts.

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { mountShadow, type ShadowMount } from "./shadow";
import { watchSelection, type SelectionEvent } from "./Selection";
import { Chip } from "./Chip";
import { Popover } from "./Popover";
import { getSettings } from "@/lib/storage";
import {
  DEFAULT_CONTENT_SETTINGS,
  DEFAULT_SETTINGS,
  toContentSettings,
  type ContentSettings,
  type ExtSettings,
} from "@/lib/types";

function Overlay({ mount }: { mount: ShadowMount }) {
  const [selection, setSelection] = useState<SelectionEvent | null>(null);
  const [open, setOpen] = useState(false);
  // Content-script state holds ContentSettings (no raw token). The
  // background SW is the only context that needs the actual token
  // string; here we just track presence/absence via `hasToken`.
  const [settings, setSettings] = useState<ContentSettings>(DEFAULT_CONTENT_SETTINGS);
  const [toast, setToast] = useState<{ msg: string; key: number } | null>(null);

  // Load settings once + listen for changes (token added in Options page).
  // We strip the token at the storage→state boundary so the React tree
  // never sees it. chrome.storage.onChanged delivers the full settings
  // object; we project it through toContentSettings before storing.
  useEffect(() => {
    void getSettings().then((s) => setSettings(toContentSettings(s)));
    function onChange(changes: { [key: string]: chrome.storage.StorageChange }, area: chrome.storage.AreaName) {
      if (area !== "local" || !changes.settings) return;
      const next = changes.settings.newValue as Partial<ExtSettings> | undefined;
      if (!next) return;
      // Reconstruct a full ExtSettings (with defaults filling missing keys)
      // before projecting — partial updates may not contain `token` even
      // when other fields change, and we want hasToken to reflect storage.
      const merged: ExtSettings = { ...DEFAULT_SETTINGS, ...next };
      setSettings(toContentSettings(merged));
    }
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  // Subscribe to user selections.
  //
  // Selection.ts dedupes against the previous text, so this fires only
  // when the SELECTED TEXT actually changes (or vanishes). That's exactly
  // what we want: clicking our own chip preserves the page selection,
  // re-fires nothing, and the popover stays open.
  useEffect(() => {
    const w = watchSelection((e) => {
      setSelection(e);
      // Selection genuinely changed (or cleared) - close any open popover
      // since it was about a different word. The dedup guarantees this
      // never fires on no-op events like "user clicked our chip".
      setOpen(false);
    }, mount.isOwnNode);
    return () => w.stop();
  }, [mount]);

  // Outside-click + Escape close the popover.
  useEffect(() => {
    if (!open) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onDocPointer(e: PointerEvent) {
      if (mount.isOwnNode(e.target as Node | null)) return;
      setOpen(false);
    }
    document.addEventListener("keydown", onEsc, true);
    // Wait for the next tick - the chip click that opens the popover is
    // also a pointerdown event we don't want to consume.
    const id = window.setTimeout(() => {
      document.addEventListener("pointerdown", onDocPointer, true);
    }, 0);
    return () => {
      document.removeEventListener("keydown", onEsc, true);
      document.removeEventListener("pointerdown", onDocPointer, true);
      window.clearTimeout(id);
    };
  }, [open, mount]);

  // Auto-dismiss toasts after a short delay.
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(id);
  }, [toast]);

  const showChip = !!selection && !open;

  return (
    <>
      {showChip && (
        <Chip
          pageRect={selection.pageRect}
          label={selection.text}
          onClick={() => setOpen(true)}
        />
      )}
      {open && selection && (
        <Popover
          selection={selection}
          settings={settings}
          onClose={() => setOpen(false)}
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

function boot() {
  // Avoid running inside the extension's own pages or about:blank.
  if (location.protocol === "chrome-extension:" || location.protocol === "about:") return;
  // The mounter is idempotent (removes any prior host), so a re-injection
  // by Chrome (e.g. on dev rebuild) doesn't pile up overlays.
  const mount = mountShadow();
  const root = createRoot(mount.reactRoot);
  root.render(
    <StrictMode>
      <Overlay mount={mount} />
    </StrictMode>,
  );
  return { mount, root };
}

let booted = boot();

// Self-healing — three known cases where our shadow host disappears or
// our React tree is suspended for hours:
//
//   1. Browser back/forward cache: the page's scripts pause when the
//      tab is left in the background or the user navigates away and
//      back. Listeners can survive but the React tree may be in a
//      suspended state. `pageshow` (with persisted=true) fires on
//      restore — we re-boot to be safe.
//
//   2. Some sites (Gmail, certain SPAs) tear down chunks of the DOM
//      including our host element. We can't reliably distinguish "the
//      site removed us" from "we're being unmounted on purpose", so
//      we observe documentElement and re-boot if our host vanishes.
//
//   3. Edge specifically has been observed to lose the content script
//      event-listener registrations after long idle windows (~hours).
//      The `visibilitychange` → `visible` transition is a cheap
//      moment to validate our host still has a live React root.
//
// The mountShadow() function is idempotent — it removes any prior host
// before creating a fresh one, so re-boot is always safe.

function ensureMounted(): void {
  if (location.protocol === "chrome-extension:" || location.protocol === "about:") return;
  const host = document.getElementById("fluentwith-overlay-host");
  if (host && host.shadowRoot && booted) return;
  // Stale: re-boot. Unmount the prior React root if we still have a
  // handle to it so React can release listeners cleanly.
  try { booted?.root.unmount(); } catch { /* page may have killed it */ }
  booted = boot();
}

// (1) bf-cache restore.
window.addEventListener("pageshow", (e) => {
  if (e.persisted) ensureMounted();
});

// (2) DOM-level removal of our host. Throttled — we don't need to
//     react to every mutation, only the ones that drop our element.
const hostObserver = new MutationObserver(() => {
  if (!document.getElementById("fluentwith-overlay-host")) {
    ensureMounted();
  }
});
hostObserver.observe(document.documentElement, { childList: true, subtree: false });

// (3) Tab returns from idle / Edge long-idle recovery. Cheap probe.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") ensureMounted();
});
