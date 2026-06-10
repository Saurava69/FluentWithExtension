// Unit tests for src/content/shadow.ts.
//
// Three contracts:
//   - mountShadow() puts an element with id="fluentwith-overlay-host"
//     on documentElement.
//   - Calling it twice removes the previous host and creates a fresh
//     one (idempotent under hot reload).
//   - isOwnNode walks up through Shadow DOM correctly so the
//     selection watcher's "is this our own UI?" check returns true
//     for nodes inside the shadow.

import { afterEach, describe, expect, it } from "vitest";
import { mountShadow } from "@/content/shadow";

afterEach(() => {
  // Each mount appends a host to documentElement; clean up so tests
  // don't bleed.
  document.getElementById("fluentwith-overlay-host")?.remove();
});

describe("shadow.mountShadow", () => {
  it("appends a host with the documented id to documentElement", () => {
    mountShadow();
    const host = document.getElementById("fluentwith-overlay-host");
    expect(host).not.toBe(null);
    expect(host?.parentNode).toBe(document.documentElement);
  });

  it("attaches a CLOSED shadow root with a style + react-root inside", () => {
    const m = mountShadow();
    // Closed mode is intentional — it prevents the host page from
    // reaching into our popover via host.shadowRoot. The mountShadow
    // helper keeps its own reference internally, so React rendering
    // and event delegation continue to work; only page-side
    // reachability is blocked. Regressing this back to "open" would
    // give any script on the page direct access to our UI tree,
    // including the Save button.
    expect(m.shadow.mode).toBe("closed");
    // The host's .shadowRoot getter must be null with closed mode —
    // this is the actual security property we care about. (If a
    // future Chrome ever changed the semantics of the "closed" string
    // without changing this getter, this assertion would catch it.)
    expect(m.host.shadowRoot).toBe(null);
    // <style> for the inlined theme.css + the react-root wrapper.
    const style = m.shadow.querySelector("style");
    expect(style).not.toBe(null);
    expect(m.reactRoot.id).toBe("fluentwith-react-root");
    expect(m.reactRoot.parentNode).toBe(m.shadow);
  });

  it("sets the host CSS so it occupies zero space and clicks fall through", () => {
    const m = mountShadow();
    // The cssText is one long string; assert the bits that matter for
    // page-coexistence (the chip would be unusable if any of these
    // regressed).
    expect(m.host.style.cssText).toContain("position: absolute");
    expect(m.host.style.cssText).toContain("pointer-events: none");
    expect(m.host.style.cssText).toContain("z-index: 2147483647");
  });

  it("is idempotent — second mount removes the first host", () => {
    const a = mountShadow();
    const b = mountShadow();
    // Old host detached from DOM…
    expect(a.host.parentNode).toBe(null);
    // …and new one attached.
    expect(b.host.parentNode).toBe(document.documentElement);
    // Only one host with our id at any time.
    expect(document.querySelectorAll("#fluentwith-overlay-host")).toHaveLength(1);
  });

  describe("isOwnNode", () => {
    it("returns true for the host itself", () => {
      const m = mountShadow();
      expect(m.isOwnNode(m.host)).toBe(true);
    });

    it("returns true for a node inside the shadow tree", () => {
      const m = mountShadow();
      const inner = document.createElement("button");
      m.reactRoot.appendChild(inner);
      expect(m.isOwnNode(inner)).toBe(true);
    });

    it("returns true for a deeply-nested node inside the shadow", () => {
      const m = mountShadow();
      const a = document.createElement("div");
      const b = document.createElement("span");
      const c = document.createElement("em");
      a.appendChild(b);
      b.appendChild(c);
      m.reactRoot.appendChild(a);
      expect(m.isOwnNode(c)).toBe(true);
    });

    it("returns false for a regular page node", () => {
      const m = mountShadow();
      const pageEl = document.createElement("p");
      document.body.appendChild(pageEl);
      expect(m.isOwnNode(pageEl)).toBe(false);
      pageEl.remove();
    });

    it("returns false for null", () => {
      const m = mountShadow();
      expect(m.isOwnNode(null)).toBe(false);
    });
  });
});
