// The rules behind the agent list: what each row says, how rows are ordered,
// and what a message turns into when it is sent.

import { failureMessage, replySnippet, sessionTimeLabel } from "./format";
import type { AgentMetaStatus, ChatThread, Draft, DroppedFile, LiveSession } from "./types";

export type RowStatus = "needs" | "reply" | "working" | "ready" | "unavailable" | "missing";

export interface AgentRow {
  agent: AgentMetaStatus;
  session: LiveSession | null;
  status: RowStatus;
  /** One line of context under the name. */
  line: string;
}

export const STATUS_LABEL: Record<RowStatus, string> = {
  needs: "Needs you",
  reply: "New reply",
  working: "Working",
  ready: "Ready",
  unavailable: "Unavailable",
  missing: "Not installed",
};

const ORDER: RowStatus[] = ["needs", "reply", "working", "ready", "unavailable", "missing"];

/** An agent's last write can land just after its answer reached us. */
const SETTLE_MS = 3000;

/** The session is busy with something other than the answer we already have. */
function workingElsewhere(session: LiveSession | null, thread: ChatThread | undefined): boolean {
  if (session?.activity !== "working") return false;
  const answered = thread?.turns[thread.turns.length - 1]?.outcome.created_at;
  return !answered || Date.parse(session.updated_at) > Date.parse(answered) + SETTLE_MS;
}

/** What a send will do: continue a session, or start one. */
function resumeLine(session: LiveSession | null, thread: ChatThread | undefined): string {
  const own = thread?.sessionExplicit ? thread.sessionId : null;
  let at = session?.updated_at;
  if (own && session?.session_id !== own) {
    at = thread?.turns[thread.turns.length - 1]?.outcome.created_at ?? undefined;
  }
  const time = at ? sessionTimeLabel(at) : "";
  if (time) return `Continues your session from ${time}`;
  return own ? "Continues your session" : "Starts a new session";
}

export function agentRow(
  agent: AgentMetaStatus,
  session: LiveSession | null,
  thread: ChatThread | undefined
): AgentRow {
  const row = (status: RowStatus, line: string): AgentRow => ({ agent, session, status, line });
  if (!agent.status.available) return row("missing", "Not found on this computer");
  if (session?.blocked) {
    return row("needs", session.blocked_detail?.trim() || "Waiting for your answer");
  }
  if (thread?.unread) {
    const last = thread.turns[thread.turns.length - 1]?.outcome;
    if (!last) return row("reply", "");
    const failed = !last.ok && !last.stopped;
    return row("reply", failed ? failureMessage(last) : replySnippet(last));
  }
  if (thread?.pending) return row("working", thread.pending.text.split("\n")[0]);
  if (workingElsewhere(session, thread)) return row("working", "Busy in its own session");
  if (agent.status.provider_down) return row("unavailable", agent.status.provider_down);
  return row("ready", resumeLine(session, thread));
}

/** Whether a message can be handed over right now, without interrupting. */
export function canReceive(row: AgentRow): boolean {
  return row.status === "ready" || row.status === "reply";
}

export function sortRows(
  rows: AgentRow[],
  recentIds: string[],
  defaultId: string | null
): AgentRow[] {
  const rank = ({ agent: { meta } }: AgentRow) => {
    const recent = recentIds.indexOf(meta.id);
    if (recent >= 0) return recent;
    return recentIds.length + (meta.id === defaultId ? 0 : 1);
  };
  return [...rows].sort(
    (a, b) =>
      ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
      rank(a) - rank(b) ||
      a.agent.meta.name.localeCompare(b.agent.meta.name)
  );
}

// "@" counts at the start or after a space, so emails and paths are safe.
const MENTION_RE = /(^|\s)@([^\s@]*)$/;

/** What follows an "@" being typed at the end of the message, else null. */
export function mentionQuery(text: string): string | null {
  return MENTION_RE.exec(text)?.[2] ?? null;
}

export function withoutMention(text: string): string {
  return text.replace(MENTION_RE, "");
}

export function matchRows(rows: AgentRow[], query: string): AgentRow[] {
  const q = query.toLowerCase();
  return rows.filter(({ agent: { meta } }) =>
    [meta.name.replace(/\s/g, ""), meta.id].some((s) => s.toLowerCase().includes(q))
  );
}

export const EMPTY_DRAFT: Draft = { text: "", files: [] };

export function hasContent(d: Draft): boolean {
  return d.text.trim() !== "" || d.files.length > 0;
}

/** Joins two drafts, keeping each file once. */
export function mergeDrafts(a: Draft, b: Draft): Draft {
  const paths = new Set(a.files.map((f) => f.path));
  return {
    text: [a.text, b.text].filter((t) => t.trim()).join("\n"),
    files: [...a.files, ...b.files.filter((f) => !paths.has(f.path))],
  };
}

function fileText(f: DroppedFile): string {
  return f.kind === "image" ? `Attached image: ${f.path}` : `File: ${f.path}\n\n${f.text ?? ""}`;
}

/** The exact text the agent receives. */
export function composeMessage(d: Draft): string {
  return [d.text.trim(), ...d.files.map(fileText)].filter(Boolean).join("\n\n");
}
