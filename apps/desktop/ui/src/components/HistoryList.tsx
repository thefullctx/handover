import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AgentLogo, Icon } from "../Icons";
import { captureSnippet, failureMessage, replySnippet, sessionTimeLabel } from "../lib/format";
import { isComposing } from "../lib/keys";
import { pointerMoved } from "../lib/pointer";
import type { SendOutcome } from "../lib/types";

interface Props {
  history: SendOutcome[];
  onOpen: (o: SendOutcome) => void;
  onBack: () => void;
}

const asked = (o: SendOutcome) => captureSnippet(o.capture ?? null) || o.prompt;

function answer(o: SendOutcome): string {
  if (o.stopped) return `Stopped. ${replySnippet(o)}`;
  if (!o.ok) return `Failed. ${failureMessage(o)}`;
  return replySnippet(o);
}

/** The last handoffs of this run, searchable. */
export default function HistoryList({ history, onOpen, onBack }: Props) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const q = query.trim().toLowerCase();
  const found = history.filter((o) =>
    `${o.agent_name}\n${asked(o)}\n${answer(o)}\n${o.receipt?.stdout ?? ""}`.toLowerCase().includes(q)
  );
  const at = Math.min(selected, found.length - 1);

  const onKeyDown = (e: KeyboardEvent) => {
    if (isComposing(e.nativeEvent) || found.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((at + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      onOpen(found[at]);
    }
  };

  return (
    <>
      <header className="view-head" data-tauri-drag-region>
        <button type="button" className="icon-btn" aria-label="Back" onClick={onBack}>
          <Icon name="back" size={18} />
        </button>
        <input
          ref={inputRef}
          className="history-search"
          aria-label="Search history"
          placeholder="Search history"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={onKeyDown}
        />
      </header>
      <div className="view-body" data-testid="history-list">
        {found.length === 0 ? (
          <p className="empty">
            {history.length > 0
              ? `Nothing matches “${query.trim()}”.`
              : "Nothing handed over yet. Handover keeps your last 10 messages here until you quit it."}
          </p>
        ) : (
          <div className="rows" role="listbox" aria-label="History">
            {found.map((o, i) => (
              <button
                key={o.id}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={i === at}
                className={`row${i === at ? " selected" : ""}`}
                data-testid={`history-${o.id}`}
                onMouseMove={(e) => pointerMoved(e) && setSelected(i)}
                onClick={() => onOpen(o)}
              >
                <span className="row-logo">
                  <AgentLogo id={o.agent_id} size={34} />
                </span>
                <span className="row-main">
                  <span className="row-title">{asked(o).split("\n")[0]}</span>
                  <span className="row-line">
                    {o.agent_name}: {answer(o)}
                  </span>
                </span>
                <span className="row-status">
                  {o.created_at ? sessionTimeLabel(o.created_at) : ""}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
