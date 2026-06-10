// Selection observer.
//
// Watches the user's selection and emits classified events. We listen on
// pointerup + keyup (NOT selectionchange directly) because selectionchange
// fires for every micro-update during a drag - filtering it client-side
// is more code than just waiting for the gesture to finish.
//
// We deduplicate against the previous emit's text so a click that doesn't
// change the selection (e.g. clicking our own chip while the word is
// still selected) doesn't fire a redundant onChange and trick the parent
// into closing the popover.

export type SelectionKind = "word" | "sentence";

export interface SelectionEvent {
  kind: SelectionKind;
  /** Trimmed text of the selection. */
  text: string;
  /** Viewport-relative bounding rect of the selection range. Useful for
   *  one-off positioning, but prefer `pageRect` for sticky placement
   *  that survives scroll. */
  rect: DOMRect;
  /** Page-relative bounding rect (rect + scrollX/scrollY). Use this with
   *  `position: absolute` so the chip/popover stays anchored to the
   *  selected word as the user scrolls. */
  pageRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  /** For words: the surrounding sentence (best effort, capped 240 chars).
   *  For sentences: equals `text`. */
  contextSentence: string;
}

export interface SelectionWatcher {
  stop(): void;
}

const DEBOUNCE_MS = 180;
const MAX_WORD_LEN = 40;
const MAX_SENTENCE_LEN = 600;

/** Start watching. `onChange(null)` fires when the selection clears.
 *  Only emits when the selected TEXT changes (or appears/disappears) -
 *  re-firing on identical text would just be noise the consumer has to
 *  filter anyway. */
export function watchSelection(
  onChange: (e: SelectionEvent | null) => void,
  /** A predicate the watcher consults to ignore selections inside its
   *  own UI (otherwise the chip's render would emit a "selection in
   *  popover" event and recurse). */
  isOwnNode: (node: Node | null) => boolean,
): SelectionWatcher {
  let timer: number | null = null;
  // Track the last emitted text so a no-op pointerup (e.g. clicking the
  // chip without changing the page selection) doesn't refire onChange.
  let lastText: string | null = null;

  function emit(next: SelectionEvent | null) {
    const nextText = next?.text ?? null;
    if (nextText === lastText) return;
    lastText = nextText;
    onChange(next);
  }

  function schedule() {
    if (timer !== null) clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      emit(read(isOwnNode));
    }, DEBOUNCE_MS);
  }

  function onPointer(e: PointerEvent) {
    // Only react to a finished drag (button up, primary pointer). Pointer
    // events targeted at our shadow-rooted chip/popover never enter the
    // selection-classification path because their target node is filtered
    // by isOwnNode further down; the early return here just saves the
    // 180ms timer setup.
    if (e.button !== 0 && e.pointerType !== "touch" && e.pointerType !== "pen") return;
    if (isOwnNode(e.target as Node | null)) return;
    schedule();
  }

  function onKey(e: KeyboardEvent) {
    // Selection-changing keys: shift+arrows, ctrl+a. We just always schedule
    // on keyup; the debounce coalesces.
    if (!e.shiftKey && e.key !== "Escape" && !(e.ctrlKey || e.metaKey)) return;
    schedule();
  }

  document.addEventListener("pointerup", onPointer, true);
  document.addEventListener("keyup", onKey, true);

  return {
    stop() {
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("pointerup", onPointer, true);
      document.removeEventListener("keyup", onKey, true);
    },
  };
}

function read(isOwnNode: (n: Node | null) => boolean): SelectionEvent | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);

  // Skip if the selection is inside our own popover/chip.
  if (isOwnNode(range.startContainer) || isOwnNode(range.endContainer)) return null;

  const raw = sel.toString();
  const text = raw.trim();
  if (!text) return null;

  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;

  const wordCount = text.split(/\s+/).length;
  let kind: SelectionKind | null = null;
  if (wordCount === 1 && text.length <= MAX_WORD_LEN) {
    kind = "word";
  } else if (wordCount >= 2 && text.length <= MAX_SENTENCE_LEN) {
    kind = "sentence";
  }
  if (!kind) return null;

  const contextSentence = kind === "word"
    ? extractContextSentence(range, text)
    : text;

  // Page-relative coords: viewport rect + scroll offset. These survive
  // scroll without a re-measure since they describe a fixed point in the
  // document.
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

  return { kind, text, rect, pageRect, contextSentence };
}

/** Pull the sentence containing the selection from the start container's
 *  text node. Best-effort: if the selection straddles tags or the parent
 *  text is unhelpful, we fall back to the selection itself. Capped at 240
 *  chars so a malformed page (one giant text node) can't blow up the
 *  payload. */
function extractContextSentence(range: Range, fallback: string): string {
  const node = range.startContainer;
  const parentText = node.nodeType === Node.TEXT_NODE
    ? (node.nodeValue || "")
    : (node.textContent || "");
  if (!parentText) return fallback;
  const offset = range.startOffset;

  // Walk left to the previous sentence terminator (or start of string).
  let start = 0;
  for (let i = offset - 1; i >= 0; i--) {
    const ch = parentText[i]!;
    if ((ch === "." || ch === "!" || ch === "?") && /\s/.test(parentText[i + 1] || " ")) {
      start = i + 1;
      break;
    }
  }
  // Walk right to the next terminator (or end of string).
  let end = parentText.length;
  for (let i = offset; i < parentText.length; i++) {
    const ch = parentText[i]!;
    if (ch === "." || ch === "!" || ch === "?") {
      end = i + 1;
      break;
    }
  }
  let sentence = parentText.slice(start, end).trim();
  if (sentence.length > 240) {
    // Prefer to keep the selected word in the middle of the cap.
    const idx = sentence.toLowerCase().indexOf(fallback.toLowerCase());
    if (idx >= 0) {
      const half = 120;
      const from = Math.max(0, idx - half);
      sentence = sentence.slice(from, from + 240).trim();
    } else {
      sentence = sentence.slice(0, 240).trim();
    }
  }
  return sentence || fallback;
}
