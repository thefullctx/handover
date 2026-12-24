import { useEffect, useRef } from "react";
import { AgentLogo, HandoverMark } from "../Icons";
import { STATUS_LABEL, type AgentRow } from "../lib/home";
import { pointerMoved } from "../lib/pointer";

interface Props {
  rows: AgentRow[];
  selected: number;
  onSelect: (i: number) => void;
  onChoose: (row: AgentRow) => void;
}

export default function AgentList({ rows, selected, onSelect, onChoose }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const selectedId = rows[selected]?.agent.meta.id;

  useEffect(() => {
    listRef.current?.querySelector(".row.selected")?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);

  return (
    <div id="agent-list" ref={listRef} className="rows" role="listbox" aria-label="Agents">
      {rows.map((row, i) => {
        const { meta } = row.agent;
        const missing = row.status === "missing";
        const on = i === selected && !missing;
        return (
          <button
            key={meta.id}
            id={`agent-option-${meta.id}`}
            data-testid={`agent-${meta.id}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={on}
            aria-disabled={missing}
            className={`row${on ? " selected" : ""}`}
            onMouseMove={(e) => pointerMoved(e) && !on && !missing && onSelect(i)}
            onClick={() => missing || onChoose(row)}
          >
            <span className="row-logo">
              <AgentLogo id={meta.id} size={34} />
            </span>
            <span className="row-main">
              <span className="row-title">{meta.name}</span>
              <span className="row-line" title={row.line}>
                {row.line}
              </span>
            </span>
            <span className={`row-status ${row.status}`}>
              {row.status === "working" ? (
                <HandoverMark size={14} passing />
              ) : (
                (row.status === "needs" || row.status === "reply") && <span className="dot" />
              )}
              {STATUS_LABEL[row.status]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
