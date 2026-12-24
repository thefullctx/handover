import { describe, expect, it } from "vitest";
import {
  agentRow,
  canReceive,
  composeMessage,
  matchRows,
  mentionQuery,
  sortRows,
  withoutMention,
} from "../lib/home";
import { replySnippet } from "../lib/format";
import type { AgentMetaStatus, AgentStatus, ChatThread, DroppedFile, PendingSend } from "../lib/types";
import { makeOutcome, makeSession } from "./fixtures";

const agent = (id: string, status: Partial<AgentStatus> = {}, name = id): AgentMetaStatus => ({
  meta: { id, name, description: "", kind: "command" },
  status: { available: true, detail: "found", running: false, ...status },
});
const thread = (over: Partial<ChatThread> = {}): ChatThread => ({
  key: 1,
  agent: agent("a").meta,
  turns: [],
  sessionId: null,
  sessionExplicit: false,
  pending: null,
  unread: false,
  draft: { text: "", files: [] },
  ...over,
});
const file = (over: Partial<DroppedFile> = {}): DroppedFile => ({
  path: "/w/build.log",
  name: "build.log",
  size: 4,
  kind: "text",
  text: "boom",
  note: null,
  ...over,
});

describe("agent rows", () => {
  it("says what each agent is doing, and what a send would do", () => {
    const at = "2026-12-24T13:43:00";
    const turn = { prompt: "", outcome: makeOutcome() };
    const blocked = makeSession({ blocked: true, blocked_detail: "Allow git push?" });
    expect(agentRow(agent("a"), blocked, undefined)).toMatchObject({
      status: "needs",
      line: "Allow git push?",
    });
    expect(agentRow(agent("a"), null, thread({ unread: true, turns: [turn] }))).toMatchObject({
      status: "reply",
      line: "Fixed the panic by adding a null check.",
    });
    const pending = { text: "Update the changelog\nplease" } as PendingSend;
    expect(agentRow(agent("a"), null, thread({ pending }))).toMatchObject({
      status: "working",
      line: "Update the changelog",
    });
    expect(agentRow(agent("a"), makeSession({ updated_at: at }), undefined)).toMatchObject({
      status: "ready",
      line: expect.stringMatching(/^Continues your session from 1:43/),
    });
    expect(agentRow(agent("a"), null, undefined)).toMatchObject({
      status: "ready",
      line: "Starts a new session",
    });
    expect(agentRow(agent("a", { provider_down: "Ollama is not running" }), null, undefined)).toMatchObject({
      status: "unavailable",
      line: "Ollama is not running",
    });
    expect(agentRow(agent("a", { available: false }), null, undefined).status).toBe("missing");
  });

  it("does not call an agent working because it just answered you", () => {
    const answered = thread({
      turns: [{ prompt: "", outcome: makeOutcome({ created_at: "2026-12-24T10:00:01Z" }) }],
    });
    const fresh = makeSession({ activity: "working", updated_at: "2026-12-24T10:00:00Z" });
    expect(agentRow(agent("a"), fresh, answered).status).toBe("ready");
    const later = makeSession({ activity: "working", updated_at: "2026-12-24T10:05:00Z" });
    expect(agentRow(agent("a"), later, answered).status).toBe("working");
  });

  it("only hands a message to an agent that can take it now", () => {
    expect(canReceive(agentRow(agent("a"), null, undefined))).toBe(true);
    expect(canReceive(agentRow(agent("a"), null, thread({ unread: true })))).toBe(true);
    expect(canReceive(agentRow(agent("a"), makeSession({ blocked: true }), undefined))).toBe(false);
    expect(canReceive(agentRow(agent("a"), makeSession({ activity: "working" }), undefined))).toBe(false);
    expect(canReceive(agentRow(agent("a", { provider_down: "x" }), null, undefined))).toBe(false);
  });

  it("orders by who needs you, then recent, default and name", () => {
    const rows = [
      agentRow(agent("missing", { available: false }), null, undefined),
      agentRow(agent("zed"), null, undefined),
      agentRow(agent("abe"), null, undefined),
      agentRow(agent("default"), null, undefined),
      agentRow(agent("recent"), null, undefined),
      agentRow(agent("down", { provider_down: "x" }), null, undefined),
      agentRow(agent("busy"), makeSession({ activity: "working" }), undefined),
      agentRow(agent("replied"), null, thread({ unread: true })),
      agentRow(agent("asks"), makeSession({ blocked: true }), undefined),
    ];
    expect(sortRows(rows, ["recent"], "default").map((r) => r.agent.meta.id)).toEqual([
      "asks", "replied", "busy", "recent", "default", "abe", "zed", "down", "missing",
    ]);
  });
});

describe("one line of a reply", () => {
  it("leaves out Markdown marks", () => {
    const line = (stdout: string) =>
      replySnippet(makeOutcome({ receipt: { ok: true, detail: "", duration_ms: 1, stdout, stderr: "" } }));
    expect(line("## The build fails in `src/a.rs:1`")).toBe("The build fails in src/a.rs:1");
    expect(line("**Done.** 2 * 3 is 6")).toBe("Done. 2 * 3 is 6");
  });
});

describe("finding an agent with @", () => {
  it("counts only at the start or after a space", () => {
    expect(mentionQuery("@dr")).toBe("dr");
    expect(mentionQuery("fix this @")).toBe("");
    expect(mentionQuery("fix\n@co")).toBe("co");
    expect(mentionQuery("mail me@site")).toBeNull();
    expect(mentionQuery("see src/@types")).toBeNull();
    expect(mentionQuery("@droid look")).toBeNull();
  });

  it("matches names with spaces, and ids", () => {
    const rows = [agent("omp", {}, "Oh My Pi"), agent("claude", {}, "Claude Code")].map((a) =>
      agentRow(a, null, undefined)
    );
    const ids = (q: string) => matchRows(rows, q).map((r) => r.agent.meta.id);
    expect(ids("ohmy")).toEqual(["omp"]);
    expect(ids("OMP")).toEqual(["omp"]);
    expect(ids("code")).toEqual(["claude"]);
    expect(ids("nobody")).toEqual([]);
  });

  it("is removed without touching the rest of the message", () => {
    expect(withoutMention("why does it fail? @dr")).toBe("why does it fail?");
    expect(withoutMention("mail me@site")).toBe("mail me@site");
  });
});

describe("the message that is sent", () => {
  it("is what you wrote, followed by the files", () => {
    expect(composeMessage({ text: "  why?\n", files: [] })).toBe("why?");
    expect(
      composeMessage({
        text: "why?",
        files: [file(), file({ kind: "image", path: "/w/a.png", text: null })],
      })
    ).toBe("why?\n\nFile: /w/build.log\n\nboom\n\nAttached image: /w/a.png");
  });
});
