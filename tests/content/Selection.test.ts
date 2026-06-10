// Unit tests for src/content/Selection.ts.
//
// Selection classification is the most failure-prone path in the
// content script: a regex change or an off-by-one in the
// surrounding-sentence walk would silently break the chip on real
// pages. We mock window.getSelection() rather than driving happy-dom's
// real selection API because (a) happy-dom's range geometry is
// approximate and not what we want to assert on, and (b) feeding the
// classifier synthetic ranges is faster and the contract is what
// matters.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchSelection, type SelectionEvent } from "@/content/Selection";

interface MockRangeOpts {
  /** Plain text that the range's start container reads as. */
  text: string;
  /** Where the user's caret/selection starts within `text`. */
  startOffset: number;
  /** Trimmed string sel.toString() returns. */
  selected: string;
  /** Bounding rect (defaults to a non-zero box so the read passes the
   *  rect.width === 0 && rect.height === 0 short-circuit). */
  rect?: { left: number; top: number; right: number; bottom: number };
}

function installMockSelection(opts: MockRangeOpts): void {
  const r = opts.rect ?? { left: 100, top: 200, right: 180, bottom: 220 };
  const range = {
    startContainer: { nodeType: 3, nodeValue: opts.text } as Node,
    endContainer: { nodeType: 3, nodeValue: opts.text } as Node,
    startOffset: opts.startOffset,
    getBoundingClientRect: () => ({
      ...r,
      x: r.left,
      y: r.top,
      width: r.right - r.left,
      height: r.bottom - r.top,
      toJSON: () => r,
    }),
  } as unknown as Range;

  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => opts.selected,
  } as unknown as Selection);
}

function installCollapsedSelection(): void {
  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: true,
    rangeCount: 0,
    getRangeAt: () => {
      throw new Error("no range");
    },
    toString: () => "",
  } as unknown as Selection);
}

/** Wait for the 180ms internal debounce + a tick. */
async function flushDebounce(): Promise<void> {
  await new Promise((r) => setTimeout(r, 220));
}

beforeEach(() => {
  // Default scroll position; the page-rect math reads window.scrollX/Y.
  Object.defineProperty(window, "scrollX", { value: 0, configurable: true });
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Selection.watchSelection", () => {
  it("classifies a single-word selection as 'word'", async () => {
    installMockSelection({
      text: "He played football yesterday.",
      startOffset: 3,
      selected: "played",
    });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe("word");
    expect(events[0]?.text).toBe("played");
    watcher.stop();
  });

  it("classifies a multi-word selection as 'sentence'", async () => {
    installMockSelection({
      text: "The quick brown fox.",
      startOffset: 4,
      selected: "quick brown fox",
    });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    expect(events[0]?.kind).toBe("sentence");
    expect(events[0]?.text).toBe("quick brown fox");
    watcher.stop();
  });

  it("ignores selections of zero-rect range (empty visual bbox)", async () => {
    installMockSelection({
      text: "ghost",
      startOffset: 0,
      selected: "ghost",
      rect: { left: 0, top: 0, right: 0, bottom: 0 },
    });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    expect(events).toHaveLength(0);
    watcher.stop();
  });

  it("does NOT emit when the same text is selected twice in a row", async () => {
    installMockSelection({
      text: "He played football.",
      startOffset: 3,
      selected: "played",
    });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    // Two pointerups, but only one emit because lastText === nextText
    // on the second pass.
    expect(events).toHaveLength(1);
    watcher.stop();
  });

  it("emits null when the selection collapses (selection cleared)", async () => {
    installMockSelection({ text: "He goes.", startOffset: 3, selected: "goes" });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();

    installCollapsedSelection();
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();

    expect(events).toHaveLength(2);
    expect(events[0]?.kind).toBe("word");
    expect(events[1]).toBe(null);
    watcher.stop();
  });

  it("rejects words longer than the 40-char cap (junk selections)", async () => {
    installMockSelection({
      text: "x".repeat(80),
      startOffset: 0,
      selected: "x".repeat(80),
    });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    // No whitespace → wordCount === 1 but length > 40 → rejected.
    expect(events).toHaveLength(0);
    watcher.stop();
  });

  it("rejects sentences longer than 600 chars", async () => {
    const long = "a ".repeat(400) + "end";
    installMockSelection({ text: long, startOffset: 0, selected: long });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    expect(events).toHaveLength(0);
    watcher.stop();
  });

  it("computes pageRect by adding scroll offsets to the viewport rect", async () => {
    Object.defineProperty(window, "scrollX", { value: 50, configurable: true });
    Object.defineProperty(window, "scrollY", { value: 1000, configurable: true });
    installMockSelection({
      text: "scroll me",
      startOffset: 7,
      selected: "me",
      rect: { left: 100, top: 200, right: 120, bottom: 220 },
    });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    expect(events[0]?.pageRect.left).toBe(150); // 100 + 50
    expect(events[0]?.pageRect.top).toBe(1200); // 200 + 1000
    expect(events[0]?.pageRect.width).toBe(20);
    watcher.stop();
  });

  it("ignores pointerup events whose target is our own UI", async () => {
    installMockSelection({ text: "owned", startOffset: 0, selected: "owned" });
    const events: (SelectionEvent | null)[] = [];
    const ownEl = document.createElement("div");
    document.body.appendChild(ownEl);
    const watcher = watchSelection(
      (e) => events.push(e),
      (n) => n === ownEl,
    );
    // Dispatch a pointerup whose target is ownEl — the watcher's
    // isOwnNode check should short-circuit.
    ownEl.dispatchEvent(new PointerEvent("pointerup", { button: 0, bubbles: true }));
    await flushDebounce();
    expect(events).toHaveLength(0);
    watcher.stop();
  });

  it("debounces rapid pointerups into one classification", async () => {
    installMockSelection({ text: "He goes.", startOffset: 3, selected: "goes" });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    // Three pointerups within the debounce window.
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    // Single emit — the timer reset on each fire and the final read
    // produced one event.
    expect(events).toHaveLength(1);
    watcher.stop();
  });

  it("stop() removes listeners (no further events after stop)", async () => {
    installMockSelection({ text: "He goes.", startOffset: 3, selected: "goes" });
    const events: (SelectionEvent | null)[] = [];
    const watcher = watchSelection((e) => events.push(e), () => false);
    watcher.stop();
    document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
    await flushDebounce();
    expect(events).toHaveLength(0);
  });

  describe("contextSentence extraction (for word selections)", () => {
    it("captures the surrounding sentence around the selected word", async () => {
      installMockSelection({
        text: "The cat slept on the mat. Then it ate fish. The end.",
        // Caret inside "slept" — startOffset points into "slept".
        startOffset: 8,
        selected: "slept",
      });
      const events: (SelectionEvent | null)[] = [];
      const watcher = watchSelection((e) => events.push(e), () => false);
      document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
      await flushDebounce();
      expect(events[0]?.contextSentence).toBe("The cat slept on the mat.");
      watcher.stop();
    });

    it("handles selection in the first sentence (no preceding terminator)", async () => {
      installMockSelection({
        text: "Quick brown fox jumps. Then naps.",
        startOffset: 6,
        selected: "brown",
      });
      const events: (SelectionEvent | null)[] = [];
      const watcher = watchSelection((e) => events.push(e), () => false);
      document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
      await flushDebounce();
      expect(events[0]?.contextSentence).toBe("Quick brown fox jumps.");
      watcher.stop();
    });

    it("falls back to the selected word when no sentence boundary found", async () => {
      installMockSelection({ text: "single", startOffset: 0, selected: "single" });
      const events: (SelectionEvent | null)[] = [];
      const watcher = watchSelection((e) => events.push(e), () => false);
      document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
      await flushDebounce();
      // Whole text is one "sentence" (no terminator) — we return the
      // full string trimmed, which equals "single".
      expect(events[0]?.contextSentence).toBe("single");
      watcher.stop();
    });

    it("caps a runaway sentence at 240 chars centered around the selected word", async () => {
      // Build a sentence with no terminators: 600 chars + word + 600 chars.
      const left = "x ".repeat(300);
      const right = " y".repeat(300);
      const text = `${left}TARGET${right}`;
      const startOffset = left.length;
      installMockSelection({ text, startOffset, selected: "TARGET" });
      const events: (SelectionEvent | null)[] = [];
      const watcher = watchSelection((e) => events.push(e), () => false);
      document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
      await flushDebounce();
      const ctx = events[0]?.contextSentence ?? "";
      expect(ctx.length).toBeLessThanOrEqual(240);
      expect(ctx.toLowerCase()).toContain("target");
      watcher.stop();
    });

    it("for sentence selections, contextSentence equals the selection", async () => {
      installMockSelection({
        text: "The quick brown fox jumps over.",
        startOffset: 0,
        selected: "The quick brown fox",
      });
      const events: (SelectionEvent | null)[] = [];
      const watcher = watchSelection((e) => events.push(e), () => false);
      document.dispatchEvent(new PointerEvent("pointerup", { button: 0 }));
      await flushDebounce();
      expect(events[0]?.contextSentence).toBe("The quick brown fox");
      watcher.stop();
    });
  });
});
