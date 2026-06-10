// Toolbar-action popup.
//
// Job: tell the user whether they're connected, show the most recent
// saves, and offer two CTAs (Open Options, Open my saves). Doesn't
// gate behavior - even with no token the lookup chip still works on
// any page.

import { useEffect, useState } from "react";
import { getRecentSaves, getSettings, getWhoamiCache } from "@/lib/storage";
import type { RecentSave, ExtSettings, WhoamiCache } from "@/lib/types";
import { resolveSafeApiBase } from "@/lib/api";

export function Popup() {
  const [settings, setSettings] = useState<ExtSettings | null>(null);
  const [recents, setRecents] = useState<RecentSave[]>([]);
  const [who, setWho] = useState<WhoamiCache | null>(null);

  useEffect(() => {
    void Promise.all([getSettings(), getRecentSaves(), getWhoamiCache()]).then(
      ([s, r, w]) => {
        setSettings(s);
        setRecents(r);
        setWho(w);
      },
    );
  }, []);

  function openOptions() {
    chrome.runtime.openOptionsPage();
  }

  function openSaves() {
    // resolveSafeApiBase strips a poisoned override (anything other than
    // https://… or http://localhost). Without this, a chrome.tabs.create
    // call would happily open `javascript:` / `http://evil.com`.
    const base = resolveSafeApiBase(settings?.apiBaseOverride);
    chrome.tabs.create({ url: `${base}/account/extension` });
  }

  if (!settings) {
    return <div className="fw-pop"><div className="fw-pop-empty">Loading…</div></div>;
  }

  const hasToken = !!settings.token;

  return (
    <div className="fw-pop">
      <header className="fw-pop-header">
        <img className="fw-pop-mark fw-pop-mark--img" src={chrome.runtime.getURL("icons/48.png")} alt="" aria-hidden="true" />
        <div style={{ display: "flex", flexDirection: "column" }}>
          <span className="fw-pop-brand">FluentWith</span>
          <span className="fw-pop-email">
            {hasToken
              ? who?.email
                ? who.email
                : "Connected — click Verify in Options"
              : "Not connected"}
          </span>
        </div>
      </header>

      {!hasToken && (
        <div className="fw-pop-banner">
          <span>Add your token to enable saving.</span>
          <button onClick={openOptions}>Open Options</button>
        </div>
      )}

      <div className="fw-pop-section">
        <h2>How to use</h2>
        <p style={{ margin: 0, color: "var(--fw-ink-2)" }}>
          Select any word or sentence on a webpage, then click the coral chip that appears.
        </p>
      </div>

      <div className="fw-pop-section" style={{ paddingBottom: 0 }}>
        <h2>Recently saved</h2>
      </div>
      {recents.length === 0 ? (
        <div className="fw-pop-empty">Nothing saved yet.</div>
      ) : (
        <ul className="fw-pop-recents">
          {recents.slice(0, 6).map((r) => (
            <li key={r.id} className="fw-pop-recent">
              <span className="fw-pop-recent-surface">{r.surface}</span>
              <span className="fw-pop-recent-meta">
                {r.kind === "word" ? "Word" : "Sentence"} · {timeAgo(r.createdAt)}
              </span>
            </li>
          ))}
        </ul>
      )}

      <footer className="fw-pop-footer">
        <button className="fw-pop-btn" onClick={openOptions}>Options</button>
        <button className="fw-pop-btn primary" onClick={openSaves}>Open FluentWith</button>
      </footer>
    </div>
  );
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`;
  return `${Math.floor(ms / 86_400_000)}d ago`;
}
