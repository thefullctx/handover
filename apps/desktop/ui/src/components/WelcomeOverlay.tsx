import { useEffect, useRef } from "react";
import { AgentLogo, HandoverMark } from "../Icons";
import { formatShortcut } from "../lib/format";
import type { AgentMeta, GalleryAgent } from "../lib/types";

interface Props {
  shortcut: string;
  /** Agents that are set up and installed. */
  ready: AgentMeta[];
  /** Catalog agents; installed ones that aren't set up can be added here. */
  gallery: GalleryAgent[];
  onAddAgent: (a: GalleryAgent) => void;
  onOpenSettings: () => void;
  onDismiss: () => void;
}

/** First launch: what was found on this computer, and the hotkey to press. */
export default function WelcomeOverlay({
  shortcut,
  ready,
  gallery,
  onAddAgent,
  onOpenSettings,
  onDismiss,
}: Props) {
  const startRef = useRef<HTMLButtonElement>(null);
  useEffect(() => startRef.current?.focus(), []);

  const known = new Set(ready.map((a) => a.id));
  const installed = gallery.filter((a) => a.detected_path && !known.has(a.id));
  const none = ready.length === 0 && installed.length === 0;

  return (
    <div className="welcome" role="dialog" aria-modal="true" aria-label="Welcome" data-testid="welcome">
      <HandoverMark size={34} />
      <h2>
        Press <kbd>{formatShortcut(shortcut)}</kbd> from any app
      </h2>
      <p>
        {none
          ? "Handover passes your message to an AI agent on this computer. None was found yet."
          : "Write a message, pick an agent, and carry on. Handover calls you back when it answers."}
      </p>
      {!none && (
        <ul className="welcome-agents" aria-label="Agents on this computer">
          {ready.map((a) => (
            <li key={a.id}>
              <span className="row-logo small">
                <AgentLogo id={a.id} size={30} />
              </span>
              <span className="row-title">{a.name}</span>
              <span className="row-status">Ready</span>
            </li>
          ))}
          {installed.map((a) => (
            <li key={a.id}>
              <span className="row-logo small">
                <AgentLogo id={a.id} size={30} />
              </span>
              <span className="row-title">{a.name}</span>
              {a.configured ? (
                <span className="row-status">Ready</span>
              ) : (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Add ${a.name}`}
                  onClick={() => onAddAgent(a)}
                >
                  Add
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="status-actions">
        {none && (
          <button type="button" className="btn primary" onClick={onOpenSettings}>
            Open Settings
          </button>
        )}
        <button
          ref={startRef}
          type="button"
          className={`btn${none ? "" : " primary"}`}
          onClick={onDismiss}
        >
          Start
        </button>
      </div>
    </div>
  );
}
