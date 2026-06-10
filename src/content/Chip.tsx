// Floating chip rendered just below the user's selection.
//
// Uses page-relative coords (selection.pageRect) so it scrolls with the
// selected word naturally - no scroll listener / re-measure needed.
//
// Visual: just the FluentWith icon, no pill background, no text label.
// Earlier revisions wrapped the icon in a coloured gradient pill with a
// "Look up" text label; users (rightly) flagged that it looked like
// extension chrome bolted onto the page rather than an unobtrusive
// affordance. The icon alone is enough — hovering reveals the action
// via title + aria-label, and a soft drop-shadow + hover-lift keep it
// readable as interactive.

import type { CSSProperties } from "react";
import type { SelectionEvent } from "./Selection";

interface Props {
  pageRect: SelectionEvent["pageRect"];
  label: string;
  onClick: () => void;
}

// Resolve the icon URL once. chrome.runtime.getURL returns
// chrome-extension://<id>/icons/32.png; the file is whitelisted under
// web_accessible_resources so pages can load it without CORS errors.
const ICON_URL = chrome.runtime.getURL("icons/32.png");

export function Chip({ pageRect, label, onClick }: Props) {
  const style: CSSProperties = {
    left: pageRect.left + pageRect.width / 2,
    top: pageRect.bottom + 8,
    transform: "translate(-50%, 0)",
  };
  return (
    <button
      type="button"
      className="fw-chip"
      style={style}
      onMouseDown={(e) => e.preventDefault() /* keep selection alive */}
      onClick={onClick}
      title={`Look up "${label}" with FluentWith`}
      aria-label={`Look up "${label}" with FluentWith`}
    >
      <img className="fw-chip-mark" src={ICON_URL} alt="" aria-hidden="true" />
    </button>
  );
}
