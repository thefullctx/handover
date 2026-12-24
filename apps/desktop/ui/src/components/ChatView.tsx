import { useEffect, useRef, useState, type RefObject } from "react";
import { AgentLogo, HandoverMark, Icon } from "../Icons";
import {
  byteLength,
  captureSnippet,
  cleanReply,
  failureMessage,
  fmtBytes,
  fmtDuration,
  fmtMs,
  PHASE_STEPS,
  phaseIndex,
  sessionTimeLabel,
  truncate,
} from "../lib/format";
import type { AgentRow } from "../lib/home";
import { Markdown } from "../lib/markdown";
import { copyText } from "../lib/tauri";
import type { ApprovalResult, ChatThread, ChatTurn, Draft, HandoffActivity } from "../lib/types";
import ApprovalCard from "./ApprovalCard";
import Composer from "./Composer";

interface Props {
  thread: ChatThread;
  /** The agent's row in the list, for its status and session. */
  row: AgentRow | undefined;
  /** Seconds since the message in flight was sent. */
  elapsed: number;
  /** Measurements of the message in flight. */
  activity: HandoffActivity | null;
  /** The reply so far, while the agent is still writing it. */
  liveReply: string;
  inputRef: RefObject<HTMLTextAreaElement>;
  approving: boolean;
  approvalNote: ApprovalResult | null;
  onApprove: (approve: boolean) => void;
  onDraft: (d: Draft) => void;
  onAskAgain: (text: string) => void;
  onStop: () => void;
  onBack: () => void;
}

function turnActivity(turn: ChatTurn): HandoffActivity | null {
  const output = [turn.outcome.receipt?.stdout ?? "", turn.outcome.receipt?.stderr ?? ""]
    .filter(Boolean)
    .join("\n");
  const promptBytes =
    turn.promptBytes ?? (turn.prompt ? byteLength(turn.prompt) : null);
  if (!output.trim() && promptBytes === null && turn.firstResponseMs == null) {
    return null;
  }
  return {
    phase: "done",
    promptBytes,
    firstResponseMs: turn.firstResponseMs ?? null,
    outputBytes: byteLength(output),
    output,
  };
}

function ActivitySection({ activity, testId }: { activity: HandoffActivity; testId: string }) {
  return (
    <details className="details" data-testid={testId}>
      <summary>Activity</summary>
      <div className="activity-body">
        <ol className="activity-phases" data-testid={`${testId}-phases`}>
          {PHASE_STEPS.map((step, idx) => {
            const active = phaseIndex(activity.phase) === idx;
            const done = activity.phase === "done" || phaseIndex(activity.phase) > idx;
            return (
              <li
                key={step.id}
                className={`activity-phase${active ? " active" : ""}${done ? " done" : ""}`}
                data-active={active ? "true" : "false"}
              >
                {step.label}
              </li>
            );
          })}
        </ol>
        <div className="activity-stats">
          <span className="activity-stat">
            <span className="activity-stat-label">Prompt</span>
            <span data-testid={`${testId}-prompt-size`}>
              {activity.promptBytes === null ? "—" : fmtBytes(activity.promptBytes)}
            </span>
          </span>
          <span className="activity-stat">
            <span className="activity-stat-label">First response</span>
            <span data-testid={`${testId}-first-response`}>
              {activity.firstResponseMs === null ? "—" : fmtMs(activity.firstResponseMs)}
            </span>
          </span>
          <span className="activity-stat">
            <span className="activity-stat-label">Output</span>
            <span data-testid={`${testId}-output-volume`}>{fmtBytes(activity.outputBytes)}</span>
          </span>
        </div>
        {activity.output.trim() && (
          <pre className="activity-output" data-testid={`${testId}-output`}>
            {truncate(activity.output, 4000)}
          </pre>
        )}
      </div>
    </details>
  );
}

const clock = (s: number) => fmtDuration(s * 1000);

function statusLine(thread: ChatThread, row: AgentRow | undefined, elapsed: number): string {
  if (thread.pending?.stopping) return "Stopping";
  if (thread.pending) return `Working, ${clock(elapsed)}`;
  switch (row?.status) {
    case "needs":
      return "Waiting for your answer";
    case "working":
    case "unavailable":
    case "missing":
      return row.line;
    default:
      return "Ready";
  }
}

/** A conversation with one agent, in the session it already has open. */
export default function ChatView({
  thread,
  row,
  elapsed,
  activity,
  liveReply,
  inputRef,
  approving,
  approvalNote,
  onApprove,
  onDraft,
  onAskAgain,
  onStop,
  onBack,
}: Props) {
  const { agent, turns, pending } = thread;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const blocked = row?.status === "needs";

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread.key, turns.length, pending?.startedAt, blocked]);

  // Follow a reply as it grows, unless the user scrolled up to read.
  const followRef = useRef(true);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && liveReply && followRef.current) el.scrollTop = el.scrollHeight;
  }, [liveReply]);

  const copyReply = (i: number, reply: string) => {
    void copyText(reply);
    setCopied(i);
    setTimeout(() => setCopied((c) => (c === i ? null : c)), 1400);
  };

  return (
    <div className="chat" data-testid="chat">
      <header className="view-head" data-tauri-drag-region>
        <button type="button" className="icon-btn" aria-label="All agents" onClick={onBack}>
          <Icon name="back" size={18} />
        </button>
        <span className="row-logo small">
          <AgentLogo id={agent.id} size={30} />
        </span>
        <span className="row-main" data-testid="chat-agent" data-tauri-drag-region>
          <span className="row-title">{agent.name}</span>
          <span className="row-line">{statusLine(thread, row, elapsed)}</span>
        </span>
        {pending && (
          <button
            type="button"
            className="btn"
            aria-label={`Stop ${agent.name}`}
            disabled={pending.stopping}
            onClick={onStop}
          >
            <Icon name="stop" size={14} />
            Stop
          </button>
        )}
      </header>

      <div
        className="view-body thread"
        ref={scrollRef}
        data-testid="chat-thread"
        onScroll={(e) => {
          const el = e.currentTarget;
          followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {turns.length === 0 && !pending && !blocked && row && <p className="empty">{row.line}</p>}

        {turns.map((turn, i) => {
          const { outcome } = turn;
          const mine = captureSnippet(outcome.capture ?? null);
          const reply = cleanReply(outcome.receipt?.stdout ?? "");
          const ok = outcome.ok || !!outcome.stopped;
          const output = outcome.receipt?.stderr?.trim() || outcome.receipt?.stdout?.trim();
          const turnAct = turnActivity(turn);
          return (
            <div className="turn" key={i}>
              <div className="mine chat-message chat-bubble">{truncate(mine, 8000) || "—"}</div>
              {ok ? (
                reply ? (
                  <div className="chat-md" data-testid="chat-reply">
                    <Markdown text={truncate(reply, 8000)} />
                  </div>
                ) : (
                  !outcome.stopped && (
                    <p className="quiet">The agent finished without returning text.</p>
                  )
                )
              ) : (
                <>
                  <p className="error-text">{failureMessage(outcome)}</p>
                  {output && (
                    <details className="details">
                      <summary>Agent output</summary>
                      <pre>{truncate(output, 4000)}</pre>
                    </details>
                  )}
                </>
              )}
              {outcome.stopped && (
                <p className="quiet" data-testid="chat-stopped">
                  Stopped
                </p>
              )}
              <div className="reply-meta" data-testid={`reply-meta-${i}`}>
                {ok && reply && (
                  <button type="button" className="link-btn" onClick={() => copyReply(i, reply)}>
                    {copied === i ? "Copied" : "Copy"}
                  </button>
                )}
                <button
                  type="button"
                  className="link-btn"
                  disabled={!!pending || !mine}
                  onClick={() => onAskAgain(mine)}
                >
                  Ask again
                </button>
                <span>{outcome.created_at ? sessionTimeLabel(outcome.created_at) : "Just now"}</span>
                {outcome.receipt && (
                  <span>
                    took <span>{fmtDuration(outcome.receipt.duration_ms)}</span>
                  </span>
                )}
                {turnAct && <ActivitySection activity={turnAct} testId={`chat-activity-${i}`} />}
              </div>
            </div>
          );
        })}

        {pending && (
          <div className="turn" data-testid="chat-inflight">
            <div className="mine">{truncate(pending.text, 8000)}</div>
            {liveReply && (
              <div className="chat-md" data-testid="chat-live">
                <Markdown text={liveReply} />
              </div>
            )}
            <div className="reply-meta">
              <span className="phase" data-testid={liveReply ? undefined : "chat-thinking"}>
                <HandoverMark size={15} passing />
                {liveReply ? "Writing" : "Waiting for the first words"}
              </span>
              {activity && <ActivitySection activity={activity} testId="chat-activity" />}
            </div>
          </div>
        )}

        {blocked && (
          <ApprovalCard
            agentName={agent.name}
            question={row.session?.blocked_detail}
            approving={approving}
            onApprove={onApprove}
            note={approvalNote}
          />
        )}
        {!blocked && approvalNote && (
          <p className="quiet" role="status" data-testid="approval-note">
            {approvalNote.message}
          </p>
        )}
      </div>

      <div className="reply-box">
        <Composer
          inputRef={inputRef}
          draft={thread.draft}
          onDraft={onDraft}
          aria-label="Chat message"
          placeholder={`Reply to ${agent.name}`}
        />
      </div>
    </div>
  );
}
