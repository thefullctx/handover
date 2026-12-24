import type { ApprovalResult } from "../lib/types";

interface Props {
  agentName: string;
  /** The line the agent is asking with, surfaced by the daemon. */
  question?: string | null;
  /** True while the decision is in flight. */
  approving?: boolean;
  /** Only an explicit press decides. */
  onApprove?: (approve: boolean) => void;
  /** Result of the last decision. */
  note?: ApprovalResult | null;
}

export default function ApprovalCard({
  agentName,
  question,
  approving = false,
  onApprove,
  note,
}: Props) {
  return (
    <div className="approval" data-testid="approval-card" role="group" aria-label="Approval needed">
      <span className="approval-title">
        <span className="dot" />
        {agentName} needs your answer
      </span>
      <code className="approval-question">
        {question?.trim() || "This session is waiting for a decision."}
      </code>
      {note && (
        <span className="approval-note" data-testid="approval-note" role="status">
          {note.message}
        </span>
      )}
      <span className="approval-actions">
        {[true, false].map((approve) => (
          <button
            key={String(approve)}
            type="button"
            className={`btn${approve ? " primary" : ""}`}
            onClick={() => onApprove?.(approve)}
            disabled={approving || !onApprove}
          >
            {approve ? "Approve" : "Deny"}
          </button>
        ))}
      </span>
    </div>
  );
}
