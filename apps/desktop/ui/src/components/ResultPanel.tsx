import { AgentLogo, Icon } from "../Icons";
import {
  captureSnippet,
  cleanReply,
  failureMessage,
  fmtDuration,
  sessionTimeLabel,
  truncate,
} from "../lib/format";
import { Markdown } from "../lib/markdown";
import { copyText } from "../lib/tauri";
import type { SendOutcome } from "../lib/types";

interface Props {
  outcome: SendOutcome;
  onBack: () => void;
  onChat: () => void;
  onAskAgain: () => void;
  onAnotherAgent: () => void;
}

/** One past handoff: what was asked, what came back, and what to do next. */
export default function ResultPanel({ outcome: o, onBack, onChat, onAskAgain, onAnotherAgent }: Props) {
  const reply = cleanReply(o.receipt?.stdout ?? "");
  const stderr = o.receipt?.stderr?.trim() ?? "";
  // What had arrived before a stop is still an answer worth reading.
  const ok = o.ok || !!o.stopped;
  const facts = [
    o.stopped ? "Stopped" : ok ? null : "Failed",
    o.created_at ? sessionTimeLabel(o.created_at) : null,
    o.receipt ? `took ${fmtDuration(o.receipt.duration_ms)}` : null,
  ].filter(Boolean);

  return (
    <>
      <header className="view-head" data-tauri-drag-region>
        <button type="button" className="icon-btn" aria-label="Back" onClick={onBack}>
          <Icon name="back" size={18} />
        </button>
        <span className="row-logo small">
          <AgentLogo id={o.agent_id} size={30} />
        </span>
        <span className="row-main" data-tauri-drag-region>
          <span className="row-title">{o.agent_name}</span>
          <span className="row-line">{facts.join(", ")}</span>
        </span>
      </header>
      <div className="view-body thread" data-testid="result-panel">
        <div className="mine">{truncate(captureSnippet(o.capture ?? null) || o.prompt, 8000)}</div>
        {ok ? (
          reply ? (
            <div className="chat-md">
              <Markdown text={truncate(reply, 20000)} />
            </div>
          ) : (
            <p className="quiet">The agent finished without returning text.</p>
          )
        ) : (
          <p className="error-text">{failureMessage(o)}</p>
        )}
        {o.stopped && <p className="quiet">Stopped</p>}
        {(stderr || (!ok && reply)) && (
          <details className="details">
            <summary>Agent output</summary>
            <pre>{truncate(stderr || reply, 6000)}</pre>
          </details>
        )}
        <details className="details">
          <summary>Exact text that was sent</summary>
          <pre>{truncate(o.prompt, 20000)}</pre>
          <button type="button" className="link-btn" onClick={() => void copyText(o.prompt)}>
            Copy sent text
          </button>
        </details>
      </div>
      <div className="result-actions">
        <button type="button" className="btn primary" onClick={onChat}>
          Keep chatting
        </button>
        <button type="button" className="btn" disabled={!reply} onClick={() => void copyText(reply)}>
          Copy answer
        </button>
        <button type="button" className="btn" onClick={onAskAgain}>
          Ask again
        </button>
        <button type="button" className="btn" onClick={onAnotherAgent}>
          Another agent
        </button>
      </div>
    </>
  );
}
