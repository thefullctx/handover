import { createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { WELCOME_STORAGE_KEY } from "../lib/types";
import * as fixtures from "./fixtures";
import { makeAgents, makeFailedOutcome, makeOutcome, makeSession } from "./fixtures";

const makePayload: typeof fixtures.makePayload = (o = {}) =>
  fixtures.makePayload({ default_agent_id: "codex", ...o });

// ---------------------------------------------------------------------------
// Tauri mock
// ---------------------------------------------------------------------------
const tauri = vi.hoisted(() => {
  const invoke = vi.fn(
    async (_cmd: string, ..._: unknown[]): Promise<unknown> => {
      throw new Error(`unhandled invoke: ${_cmd}`);
    }
  );
  const listeners: Record<string, (e: { payload?: unknown }) => void> = {};
  const listen = vi.fn(
    async (event: string, cb: (e: { payload?: unknown }) => void) => {
      listeners[event] = cb;
      return () => {
        delete listeners[event];
      };
    }
  );
  return {
    invoke,
    listen,
    listeners,
    getPalettePayload: () => invoke("palette_payload"),
    getRecentHandoffs: () => invoke("recent_handoffs"),
    sendHandoff: (
      actionId: string,
      agentId: string,
      capture: unknown,
      sessionId?: unknown
    ) => invoke("send_handoff", { actionId, agentId, capture, sessionId: sessionId ?? null }),
    stopHandoff: (id: string) => invoke("stop_handoff", { id }),
    hidePalette: () => invoke("hide_palette"),
    copyText: (text: string) => invoke("copy_text", { text }),
    openUrl: (url: string) => invoke("open_url", { url }),
    setPaletteHeight: (height: number) => invoke("set_palette_height", { height }),
    notifyResult: (title: string, body: string) => invoke("notify_result", { title, body }),
    openSettingsWindow: (tab?: string) => invoke("open_settings_window", { tab: tab ?? null }),
    clearHistory: () => invoke("clear_history"),
    getAppInfo: () => invoke("app_info"),
    getConfiguredAgents: () => invoke("configured_agents"),
    getAvailableAgents: () => invoke("available_agents"),
    listAgentStatuses: () => invoke("list_agents"),
    addAgent: (config: unknown) => invoke("add_agent", config),
    removeAgent: (id: string) => invoke("remove_agent", { id }),
    makeDefaultAgent: (id: string) => invoke("set_default_agent", { id }),
    setAgentEnabled: (id: string, enabled: boolean) =>
      invoke("set_agent_enabled", { id, enabled }),
    configureAgent: (id: string, binaryPath: string | null) =>
      invoke("configure_agent", { id, binaryPath }),
    setQuickSend: (enabled: boolean) => invoke("set_quick_send", { enabled }),
    setNotifications: (enabled: boolean) => invoke("set_notifications", { enabled }),
    setAppearance: (appearance: string) => invoke("set_appearance", { appearance }),
    setShortcut: (shortcut: string) => invoke("set_shortcut", { shortcut }),
    setLaunchAtStartup: (enabled: boolean) => invoke("set_launch_at_startup", { enabled }),
    setExcludedPaths: (patterns: string[]) => invoke("set_excluded_paths", { patterns }),
    revealConfig: () => invoke("reveal_config"),
    takeSettingsTab: () => invoke("take_settings_tab"),
    readDroppedFiles: (paths: string[]) => invoke("read_dropped_files", { paths }),
    approveSession: (agentId: string, sessionId: string, approve: boolean) =>
      invoke("approve_session", { agentId, sessionId, approve }),
  };
});
vi.mock("../lib/tauri", () => tauri);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const sentCalls = () => tauri.invoke.mock.calls.filter((c) => c[0] === "send_handoff");

async function renderApp(
  payload = makePayload(),
  history: unknown[] = [],
  handlers: Record<string, unknown> = {}
) {
  tauri.invoke.mockImplementation(async (cmd: string) => {
    if (cmd in handlers) return handlers[cmd];
    switch (cmd) {
      case "palette_payload":
        return payload;
      case "recent_handoffs":
        return history;
      case "notify_result":
      case "hide_palette":
      case "copy_text":
      case "set_palette_height":
      case "open_settings_window":
      case "clear_history":
        return undefined;
      case "read_dropped_files":
        return [];
      default:
        throw new Error(`unhandled invoke: ${cmd}`);
    }
  });
  tauri.invoke.mockClear();
  const user = userEvent.setup();
  render(<App />);
  // The palette lands on the list with the message box ready.
  await waitFor(() => expect(screen.getByLabelText("Message")).toBeInTheDocument());
  return user;
}

/** Chooses an agent directly from the list. */
async function chooseAgent(
  user: ReturnType<typeof userEvent.setup>,
  name: RegExp
) {
  await user.click(screen.getByRole("option", { name }));
  await waitFor(() => expect(screen.getByTestId("chat")).toBeInTheDocument());
}

const box = () => screen.getByLabelText("Message");
const row = (name: RegExp) => screen.getByRole("option", { name });
const order = () => screen.getAllByRole("option").map((o) => o.getAttribute("data-testid"));
const lastText = () => {
  const calls = sentCalls();
  return (calls[calls.length - 1][1] as { capture: { content: { text: string } } }).capture.content.text;
};
const FILE = { path: "/w/a.log", name: "a.log", size: 2048, kind: "text", text: "boom", note: null };
const drop = (...paths: string[]) => tauri.listeners["tauri://drag-drop"]({ payload: { paths } });

describe("palette — write first, then pick who gets it", () => {
  it("opens on an empty, focused message box above the agents", async () => {
    await renderApp();
    await waitFor(() => expect(box()).toHaveFocus());
    expect(box()).toHaveValue("");
    expect(screen.getByRole("listbox", { name: "Agents" })).toBeInTheDocument();
  });

  it("sends the message to the selected agent on Enter and opens its chat", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: new Promise(() => {}) });
    await user.type(box(), "why does it fail?");
    expect(screen.getByTestId("footer")).toHaveTextContent("Send to Codex");
    await user.keyboard("{ArrowDown}");
    expect(screen.getByTestId("footer")).toHaveTextContent("Send to Hermes");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(1));
    expect(sentCalls()[0][1]).toMatchObject({ actionId: "ask", agentId: "hermes" });
    expect(lastText()).toBe("why does it fail?");
    expect(screen.getByTestId("chat-agent")).toHaveTextContent("Hermes");
    await user.keyboard("{Escape}");
    expect(box()).toHaveValue("");
  });

  it("opens the chat without sending when there is no message", async () => {
    const user = await renderApp();
    expect(screen.getByTestId("footer")).toHaveTextContent("Open Codex");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("chat-agent")).toHaveTextContent("Codex");
    expect(sentCalls()).toHaveLength(0);
  });

  it.each([
    ["waiting for an answer", { blocked: true }],
    ["working", { activity: "working" as const }],
  ])("does not send to an agent that is %s, and keeps the text in its reply box", async (_n, over) => {
    const user = await renderApp(
      makePayload({ sessions: [makeSession({ agent_id: "hermes", ...over })] })
    );
    await user.type(box(), "one more thing");
    await user.click(row(/Hermes/));
    expect(screen.getByLabelText("Chat message")).toHaveValue("one more thing");
    expect(sentCalls()).toHaveLength(0);
  });

  it("finds an agent with @ and leaves the name out of the message", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: new Promise(() => {}) });
    await user.type(box(), "look at this @her");
    expect(order()).toEqual(["agent-hermes"]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(1));
    expect(sentCalls()[0][1]).toMatchObject({ agentId: "hermes" });
    expect(lastText()).toBe("look at this");
  });

  it("keeps the whole list, and the text, when @ matches nobody", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: new Promise(() => {}) });
    await user.type(box(), "ask @nobody");
    expect(order()).toHaveLength(2);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(1));
    expect(lastText()).toBe("ask @nobody");
  });

  it("moves the caret, not the selection, inside a longer message", async () => {
    const user = await renderApp();
    await user.type(box(), "one{Shift>}{Enter}{/Shift}two{Shift>}{Enter}{/Shift}three");
    const el = box() as HTMLTextAreaElement;
    expect(el.value).toBe("one\ntwo\nthree");
    el.setSelectionRange(5, 5);
    await user.keyboard("{ArrowDown}");
    expect(row(/Codex/)).toHaveAttribute("aria-selected", "true");
    el.setSelectionRange(9, 9);
    await user.keyboard("{ArrowDown}");
    expect(row(/Hermes/)).toHaveAttribute("aria-selected", "true");
  });

  it("goes straight to a row with Command and its number", async () => {
    const user = await renderApp();
    await user.keyboard("{Meta>}2{/Meta}");
    expect(screen.getByTestId("chat-agent")).toHaveTextContent("Hermes");
  });

  it("hides on Escape and keeps the unsent message", async () => {
    const user = await renderApp();
    await user.type(box(), "half a thought");
    await user.keyboard("{Escape}");
    expect(tauri.invoke).toHaveBeenCalledWith("hide_palette");
    tauri.listeners["palette:open"]({});
    await waitFor(() => expect(box()).toHaveValue("half a thought"));
  });

  it("keeps the chosen agent selected when reopened with an unsent message", async () => {
    const handlers: Record<string, unknown> = {};
    const user = await renderApp(makePayload(), [], handlers);
    await user.type(box(), "half a thought");
    await user.keyboard("{ArrowDown}{Escape}");
    handlers.palette_payload = makePayload({
      sessions: [makeSession({ agent_id: "codex", blocked: true })],
    });
    tauri.listeners["palette:open"]({});
    await waitFor(() => expect(row(/Codex/)).toHaveTextContent("Needs you"));
    expect(row(/Hermes/)).toHaveAttribute("aria-selected", "true");
  });

  it("updates labels in place and re-orders only the next time it is shown", async () => {
    const w = window as unknown as { __handoverStatusPollMs?: number };
    w.__handoverStatusPollMs = 40;
    try {
      const handlers: Record<string, unknown> = {};
      await renderApp(makePayload(), [], handlers);
      expect(order()).toEqual(["agent-codex", "agent-hermes"]);
      handlers.palette_payload = makePayload({
        sessions: [makeSession({ agent_id: "hermes", blocked: true, blocked_detail: "Push?" })],
      });
      await waitFor(() => expect(row(/Hermes/)).toHaveTextContent(/Push\?.*Needs you/));
      expect(order()).toEqual(["agent-codex", "agent-hermes"]);
      tauri.listeners["palette:open"]({});
      await waitFor(() => expect(order()).toEqual(["agent-hermes", "agent-codex"]));
    } finally {
      delete w.__handoverStatusPollMs;
    }
  });

  it("dims agents that are not installed and never selects them", async () => {
    const missing = {
      meta: { id: "claude", name: "Claude Code", description: "", kind: "command", demo: false },
      status: { available: false, running: false, detail: "not found" },
    };
    const user = await renderApp(makePayload({ agents: [missing, ...makeAgents()] }));
    expect(order()).toEqual(["agent-codex", "agent-hermes", "agent-claude"]);
    expect(row(/Claude Code/)).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{ArrowUp}");
    expect(row(/Hermes/)).toHaveAttribute("aria-selected", "true");
    await user.click(row(/Claude Code/));
    expect(screen.queryByTestId("chat")).not.toBeInTheDocument();
  });

  it("says when an agent's model provider is down and does not waste a send", async () => {
    const [hermes] = makeAgents();
    hermes.status = { ...hermes.status, provider_down: "Ollama is not running" };
    const user = await renderApp(makePayload({ agents: [hermes] }));
    expect(row(/Hermes/)).toHaveTextContent(/Ollama is not running.*Unavailable/);
    await user.type(box(), "hello{Enter}");
    expect(screen.getByLabelText("Chat message")).toHaveValue("hello");
    expect(sentCalls()).toHaveLength(0);
  });

  it("selects a row only when the pointer really moves over it", async () => {
    await renderApp();
    const move = (movementX: number) => {
      const e = createEvent.mouseMove(row(/Hermes/));
      Object.defineProperties(e, { movementX: { value: movementX }, movementY: { value: 0 } });
      fireEvent(row(/Hermes/), e);
    };
    // WebKit reports a move when a list appears under a resting pointer.
    move(0);
    expect(row(/Codex/)).toHaveAttribute("aria-selected", "true");
    move(3);
    expect(row(/Hermes/)).toHaveAttribute("aria-selected", "true");
  });

  it("wires the message box to the list for screen readers", async () => {
    const user = await renderApp();
    expect(box()).toHaveAttribute("aria-controls", "agent-list");
    expect(box()).toHaveAttribute("aria-activedescendant", "agent-option-codex");
    await user.keyboard("{ArrowDown}");
    expect(box()).toHaveAttribute("aria-activedescendant", "agent-option-hermes");
  });

  it("offers Settings when there are no agents, and from the footer", async () => {
    const user = await renderApp(makePayload({ agents: [] }));
    await user.click(screen.getByRole("button", { name: "Add an agent" }));
    expect(tauri.invoke).toHaveBeenCalledWith("open_settings_window", { tab: "agents" });
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(tauri.invoke).toHaveBeenCalledWith("open_settings_window", { tab: null });
  });

  it("opens the shortcuts page with ? from an empty box, and types it otherwise", async () => {
    const user = await renderApp();
    await user.type(box(), "?");
    expect(tauri.invoke).toHaveBeenCalledWith("open_settings_window", { tab: "shortcuts" });
    expect(box()).toHaveValue("");
    await user.type(box(), "why?");
    expect(box()).toHaveValue("why?");
  });

  it("uses the fixed height for chat", async () => {
    const { PANEL_CARD_HEIGHT } = await import("../lib/usePaletteSize");
    const user = await renderApp();
    await chooseAgent(user, /Codex/);
    await waitFor(() =>
      expect(tauri.invoke).toHaveBeenLastCalledWith("set_palette_height", { height: PANEL_CARD_HEIGHT })
    );
  });
});

describe("palette — dropped files and text", () => {
  it("attaches files as chips and sends them after the message", async () => {
    const user = await renderApp(makePayload(), [], {
      send_handoff: new Promise(() => {}),
      read_dropped_files: [FILE],
    });
    drop("/w/a.log");
    expect(await screen.findByText("a.log")).toBeInTheDocument();
    expect(screen.getByTestId("dropped-files")).toHaveTextContent("2.0 KB");
    await user.type(box(), "why?{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(1));
    expect(lastText()).toBe("why?\n\nFile: /w/a.log\n\nboom");
    await user.keyboard("{Escape}");
    expect(screen.queryByText("a.log")).not.toBeInTheDocument();
  });

  it("holds several files, once each, and removes them one by one", async () => {
    const user = await renderApp(makePayload(), [], {
      read_dropped_files: [FILE, { ...FILE, path: "/w/b.log", name: "b.log" }],
    });
    drop("/w/a.log", "/w/b.log");
    await screen.findByText("b.log");
    drop("/w/a.log", "/w/b.log");
    await waitFor(() => expect(screen.getAllByText("a.log")).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Remove a.log" }));
    expect(screen.queryByText("a.log")).not.toBeInTheDocument();
    expect(screen.getByText("b.log")).toBeInTheDocument();
  });

  it("attaches the readable files and still explains the refused one", async () => {
    await renderApp(makePayload(), [], {
      read_dropped_files: [FILE, { ...FILE, path: "/w/.env", name: ".env", kind: "other", text: null, note: "refused" }],
    });
    drop("/w/a.log", "/w/.env");
    expect(await screen.findByText("a.log")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(".env: refused");
  });

  it("adds dropped text to what you already wrote", async () => {
    const user = await renderApp();
    await user.type(box(), "look:");
    const root = document.querySelector<HTMLElement>(".palette")!;
    fireEvent.dragEnter(root, { dataTransfer: { getData: () => "", files: [] } });
    expect(screen.getByTestId("drop-overlay")).toBeInTheDocument();
    fireEvent.drop(root, { dataTransfer: { getData: () => "fatal: disk full", files: [] } });
    expect(box()).toHaveValue("look:\nfatal: disk full");
  });

  it("attaches to the open chat when one is open", async () => {
    const user = await renderApp(makePayload(), [], { read_dropped_files: [FILE] });
    await chooseAgent(user, /Codex/);
    drop("/w/a.log");
    expect(await screen.findByText("a.log")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("a.log")).not.toBeInTheDocument();
    await chooseAgent(user, /Codex/);
    expect(screen.getByText("a.log")).toBeInTheDocument();
  });
});

describe("palette — opening and hiding", () => {
  const open = () => tauri.listeners["palette:open"]({});
  async function chatThenHide() {
    localStorage.setItem(WELCOME_STORAGE_KEY, "1");
    const user = await renderApp(makePayload(), [], { send_handoff: makeOutcome({ agent_id: "codex" }) });
    await chooseAgent(user, /Codex/);
    await user.type(screen.getByLabelText("Chat message"), "hello{Enter}");
    await screen.findByTestId("chat-reply");
    tauri.listeners["palette:hidden"]({});
    return user;
  }
  const later = (min: number) => {
    const now = Date.now();
    return vi.spyOn(Date, "now").mockReturnValue(now + min * 60_000);
  };
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("opens where you left it", async () => {
    await chatThenHide();
    later(9);
    open();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId("chat-reply")).toBeInTheDocument();
  });

  it("opens on the list after ten idle minutes, with the conversation kept", async () => {
    const user = await chatThenHide();
    later(10);
    open();
    await waitFor(() => expect(box()).toBeInTheDocument());
    await user.click(row(/Codex/));
    expect(screen.getByTestId("chat-reply")).toBeInTheDocument();
  });

  it("keeps each agent's conversation and unsent text", async () => {
    const user = await chatThenHide();
    await user.type(screen.getByLabelText("Chat message"), "next question");
    await user.keyboard("{Escape}");
    await chooseAgent(user, /Hermes/);
    expect(screen.getByLabelText("Chat message")).toHaveValue("");
    await user.keyboard("{Escape}");
    await chooseAgent(user, /Codex/);
    expect(screen.getByLabelText("Chat message")).toHaveValue("next question");
    expect(screen.getByTestId("chat-reply")).toBeInTheDocument();
  });
});

describe("palette — chat with an agent (verbatim, session-aware)", () => {
  it("starts the composer empty and sends a typed message verbatim as 'ask'", async () => {
    const user = await renderApp(makePayload({ quick_send: false }), [], {
      send_handoff: makeOutcome(),
    });
    await chooseAgent(user, /Codex/);

    const composer = screen.getByLabelText("Chat message");
    expect(composer).toHaveValue("");
    await user.click(composer);
    await user.keyboard("panic: something exploded");

    await user.keyboard("{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(1));
    expect(sentCalls()[0][1]).toMatchObject({ actionId: "ask", agentId: "codex" });
    expect((sentCalls()[0][1] as { capture: { content: { text: string } } }).capture.content.text).toBe(
      "panic: something exploded"
    );
    await waitFor(() =>
      expect(screen.getByTestId("chat-reply")).toHaveTextContent(/Fixed the panic by adding a null check/)
    );
  });

  it("lets the daemon resolve the first message, then pins follow-ups to the adopted session", async () => {
    const SID = "20260814_031532_0bb565";
    const user = await renderApp(
      makePayload({
        agents: makeAgents([{ status: { available: true, detail: "found", running: true } }]),
        sessions: [makeSession({ agent_id: "hermes", activity: "idle", session_id: SID })],
      }),
      [],
      { send_handoff: makeOutcome({ session_id: SID }) }
    );
    await chooseAgent(user, /Hermes/);

    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(1));
    expect(sentCalls()[0][1]).toMatchObject({ actionId: "ask", agentId: "hermes", sessionId: null });

    await waitFor(() =>
      expect(screen.getByTestId("chat-reply")).toHaveTextContent(/Fixed the panic by adding a null check/)
    );
    await user.click(composer);
    await user.keyboard("and then?");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(2));
    expect(sentCalls()[1][1]).toMatchObject({ actionId: "ask", agentId: "hermes", sessionId: SID });
  });

  it("shows the reply duration on the agent's message", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: makeOutcome() });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByTestId("chat-reply")).toHaveTextContent(/Fixed the panic by adding a null check/)
    );
    expect(screen.getByText("0:45")).toBeInTheDocument();
  });

  it("shows the mark passing its ball until the first words arrive", async () => {
    const pending = deferred<unknown>();
    const user = await renderApp(makePayload(), [], { send_handoff: pending.promise });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");
    const inflight = await screen.findByTestId("chat-inflight");
    expect(within(inflight).getByText(/Waiting for the first words/)).toBeInTheDocument();
    expect(inflight.querySelector(".pass-ball")).not.toBeNull();
    pending.resolve(makeOutcome());
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());
  });

  it("keeps a failed exchange in the thread instead of bouncing out", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: makeFailedOutcome() });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByText(/did not respond within/)).toBeInTheDocument()
    );
    expect(screen.getByTestId("chat")).toBeInTheDocument();
    expect(document.querySelectorAll(".chat-message")).toHaveLength(1);
  });

  it("shows the reply as it is written", async () => {
    const pending = deferred<unknown>();
    const user = await renderApp(makePayload(), [], { send_handoff: pending.promise });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");

    const inflight = await screen.findByTestId("chat-inflight");
    expect(screen.getByText(/^Working/)).toBeInTheDocument();
    tauri.listeners["handoff:started"]({ payload: { id: "handoff-0", prompt_len: 128 } });
    tauri.listeners["handoff:output"]({
      payload: { id: "handoff-0", stream: "stdout", chunk: "Working through" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("chat-activity-output-volume")).toHaveTextContent("15 B")
    );
    expect(within(inflight).getByTestId("chat-live")).toHaveTextContent("Working through");
    expect(within(inflight).queryByTestId("chat-thinking")).not.toBeInTheDocument();
    expect(within(inflight).getByTestId("chat-activity")).not.toHaveAttribute("open");

    pending.resolve(makeOutcome());
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());
  });
});

describe("palette — stop and live replies", () => {
  async function sendPending(outcome: Promise<unknown>) {
    const user = await renderApp(makePayload(), [], {
      send_handoff: outcome,
      stop_handoff: true,
      notify_result: null,
    });
    await chooseAgent(user, /Codex/);
    await user.click(screen.getByLabelText("Chat message"));
    await user.keyboard("what's next{Enter}");
    await screen.findByTestId("chat-inflight");
    return user;
  }
  const started = () =>
    tauri.listeners["handoff:started"]({
      payload: { id: "handoff-7", agent_id: "codex", prompt_len: 9 },
    });
  const output = (stream: string, chunk: string) =>
    tauri.listeners["handoff:output"]({ payload: { id: "handoff-7", stream, chunk } });
  const stops = () => tauri.invoke.mock.calls.filter((c) => c[0] === "stop_handoff");
  const stopped = (stdout: string) =>
    makeOutcome({
      ok: false,
      stopped: true,
      agent_id: "codex",
      agent_name: "Codex",
      error: "Stopped",
      receipt: { ok: false, detail: "Stopped", duration_ms: 3000, stdout, stderr: "log noise" },
    });

  it("does not mix the agent's log output into the live reply", async () => {
    const pending = deferred<unknown>();
    await sendPending(pending.promise);
    started();
    output("stderr", "loading model");
    await waitFor(() =>
      expect(screen.getByTestId("chat-activity-output")).toHaveTextContent("loading model")
    );
    expect(screen.queryByTestId("chat-live")).not.toBeInTheDocument();
    expect(screen.getByTestId("chat-thinking")).toBeInTheDocument();
    pending.resolve(makeOutcome());
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());
  });

  it("stops the request and keeps what had arrived", async () => {
    const pending = deferred<unknown>();
    const user = await sendPending(pending.promise);
    started();
    output("stdout", "Half an answ");
    await screen.findByTestId("chat-live");
    await user.click(screen.getByRole("button", { name: "Stop Codex" }));
    expect(stops()).toEqual([["stop_handoff", { id: "handoff-7" }]]);
    expect(screen.getByRole("button", { name: "Stop Codex" })).toBeDisabled();

    pending.resolve(stopped("Half an answ"));
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());
    const thread = screen.getByTestId("chat-thread");
    expect(within(thread).getByTestId("chat-reply")).toHaveTextContent("Half an answ");
    expect(within(thread).getByTestId("chat-stopped")).toHaveTextContent("Stopped");
    expect(thread.querySelector(".chat-text.error")).toBeNull();
    expect(tauri.invoke.mock.calls.filter((c) => c[0] === "notify_result")).toHaveLength(0);
  });

  it("stops a request whose id was not known yet as soon as it is", async () => {
    const pending = deferred<unknown>();
    const user = await sendPending(pending.promise);
    await user.click(screen.getByRole("button", { name: "Stop Codex" }));
    expect(stops()).toHaveLength(0);
    started();
    await waitFor(() => expect(stops()).toEqual([["stop_handoff", { id: "handoff-7" }]]));
    pending.resolve(stopped(""));
    await waitFor(() => expect(screen.getByTestId("chat-stopped")).toBeInTheDocument());
    expect(screen.queryByTestId("chat-reply")).not.toBeInTheDocument();
  });

  it("lists a stopped handoff as stopped, not failed", async () => {
    const user = await renderApp(makePayload(), [{ ...stopped(""), id: "handoff-7" }]);
    await user.click(screen.getByRole("button", { name: "History" }));
    const row = await screen.findByTestId("history-handoff-7");
    expect(row).toHaveTextContent("Stopped");
    expect(row).not.toHaveTextContent("Failed");
    await user.click(row);
    expect(await screen.findByTestId("result-panel")).toHaveTextContent("Stopped");
  });
});

describe("palette — handoff activity (real measurements, no guessing)", () => {
  async function sendPending(user: ReturnType<typeof userEvent.setup>) {
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");
    await screen.findByTestId("chat-inflight");
  }

  it("shows the daemon-measured prompt size and an unmeasured first-response stat", async () => {
    const pending = deferred<unknown>();
    const user = await renderApp(makePayload(), [], { send_handoff: pending.promise });
    await sendPending(user);

    tauri.listeners["handoff:started"]({ payload: { id: "handoff-9", prompt_len: 2048 } });
    const activity = await screen.findByTestId("chat-activity");
    await waitFor(() =>
      expect(screen.getByTestId("chat-activity-prompt-size")).toHaveTextContent("2.0 KB")
    );
    expect(screen.getByTestId("chat-activity-first-response")).toHaveTextContent("—");
    expect(within(activity).getByText("Sending context")).toHaveAttribute("data-active", "true");
    expect(within(activity).getByText("Agent responding")).toHaveAttribute("data-active", "false");

    pending.resolve(makeOutcome());
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());
  });

  it("advances the phase and records first-response time from the output stream", async () => {
    const pending = deferred<unknown>();
    const user = await renderApp(makePayload(), [], { send_handoff: pending.promise });
    await sendPending(user);
    tauri.listeners["handoff:started"]({ payload: { id: "handoff-9", prompt_len: 512 } });

    tauri.listeners["handoff:output"]({
      payload: { id: "handoff-9", stream: "stdout", chunk: "Working through it" },
    });
    await waitFor(() =>
      expect(screen.getByText("Agent responding")).toHaveAttribute("data-active", "true")
    );
    expect(screen.getByTestId("chat-activity-first-response")).not.toHaveTextContent("—");
    expect(screen.getByTestId("chat-activity-output-volume")).toHaveTextContent("18 B");
    expect(screen.getByTestId("chat-activity-output")).toHaveTextContent("Working through it");

    pending.resolve(makeOutcome());
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());
    const steps = screen.getByTestId("chat-activity-0-phases");
    expect(steps.querySelectorAll('[data-active="true"]')).toHaveLength(0);
    expect(screen.getAllByText(/Wrapping up/).length).toBeGreaterThan(0);
  });

  it("reports the completed handoff's receipt output as the output volume", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: makeOutcome() });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByTestId("chat-reply")).toHaveTextContent(/Fixed the panic by adding a null check/)
    );
    const activity = screen.getByTestId("chat-activity-0");
    expect(within(activity).getByText(/Fixed the panic/)).toBeInTheDocument();
    expect(screen.getByTestId("chat-activity-0-output-volume")).toHaveTextContent(/B|KB/);
  });

  it("shows your message in a clean bubble without a label or prompt disclosure", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: makeOutcome() });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByTestId("chat-reply")).toHaveTextContent(/Fixed the panic by adding a null check/)
    );

    const message = document.querySelector(".chat-message.chat-bubble") as HTMLElement;
    expect(message).toHaveTextContent(/^panic: something exploded$/);
    expect(screen.queryByText("You")).not.toBeInTheDocument();
    expect(screen.queryByText("Prompt that was sent")).not.toBeInTheDocument();
  });

  it("copies a reply and retries the same message from the line under it", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: makeOutcome() });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.click(composer);
    await user.keyboard("what's next");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(screen.getByTestId("chat-reply")).toHaveTextContent(/Fixed the panic by adding a null check/)
    );
    const meta = screen.getByTestId("reply-meta-0");

    await user.click(within(meta).getByRole("button", { name: /Copy/ }));
    const copies = tauri.invoke.mock.calls.filter((c) => c[0] === "copy_text");
    expect(copies[copies.length - 1]?.[1]).toEqual({
      text: "Fixed the panic by adding a null check.\nDone.",
    });
    expect(within(meta).getByRole("button", { name: /Copied/ })).toBeInTheDocument();

    const before = sentCalls().length;
    await user.click(within(meta).getByRole("button", { name: /Ask again/ }));
    await waitFor(() => expect(sentCalls().length).toBe(before + 1));
    const sent = sentCalls();
    const retried = sent[sent.length - 1]?.[1] as { capture: { content: { text: string } } };
    expect(retried.capture.content.text).toBe("panic: something exploded");
  });

  it("does not carry the previous handoff's prompt size into the next one", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: makeOutcome() });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");

    await user.click(composer);
    await user.keyboard("first");
    await user.keyboard("{Enter}");
    await screen.findByTestId("chat-inflight");
    tauri.listeners["handoff:started"]({ payload: { id: "handoff-1", prompt_len: 4096 } });
    await waitFor(() =>
      expect(screen.getByTestId("chat-activity-prompt-size")).toHaveTextContent("4.0 KB")
    );
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());

    await user.click(composer);
    await user.keyboard("second");
    await user.keyboard("{Enter}");
    await screen.findByTestId("chat-inflight");
    expect(screen.getByTestId("chat-activity-prompt-size")).toHaveTextContent("—");
  });

  it("drops chunks from a stale handoff that arrive after the next send began", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: makeOutcome() });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");

    await user.click(composer);
    await user.keyboard("first");
    await user.keyboard("{Enter}");
    await screen.findByTestId("chat-inflight");
    tauri.listeners["handoff:started"]({ payload: { id: "handoff-1", prompt_len: 128 } });
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());

    await user.click(composer);
    await user.keyboard("second");
    await user.keyboard("{Enter}");
    await screen.findByTestId("chat-inflight");

    tauri.listeners["handoff:output"]({
      payload: { id: "handoff-1", stream: "stdout", chunk: "STALE OUTPUT" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("chat-activity-output-volume")).not.toHaveTextContent("STALE")
    );
    expect(screen.queryByText("STALE OUTPUT")).not.toBeInTheDocument();

    tauri.listeners["handoff:started"]({ payload: { id: "handoff-2", prompt_len: 128 } });
    tauri.listeners["handoff:output"]({
      payload: { id: "handoff-2", stream: "stdout", chunk: "FRESH OUTPUT" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("chat-activity-output-volume")).toHaveTextContent(/12 B/)
    );
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());
  });

  it("gives every turn its own activity panel with its own measurements", async () => {
    const first = deferred<unknown>();
    const user = await renderApp(makePayload(), [], { send_handoff: first.promise });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");

    await user.click(composer);
    await user.keyboard("first");
    await user.keyboard("{Enter}");
    await screen.findByTestId("chat-inflight");
    tauri.listeners["handoff:started"]({ payload: { id: "handoff-1", prompt_len: 1024 } });
    tauri.listeners["handoff:output"]({
      payload: { id: "handoff-1", stream: "stdout", chunk: "FIRST REPLY" },
    });
    first.resolve(makeOutcome({ id: "handoff-1", receipt: { ok: true, detail: "ok", duration_ms: 1000, stdout: "FIRST REPLY", stderr: "" } }));
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());

    const second = deferred<unknown>();
    tauri.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "send_handoff") return second.promise;
      if (cmd === "palette_payload") return makePayload();
      if (cmd === "recent_handoffs") return [];
      if (["notify_result", "hide_palette", "copy_text", "set_palette_height", "open_settings_window", "clear_history"].includes(cmd)) return undefined;
      if (cmd === "read_dropped_files") return [];
      throw new Error(`unhandled invoke: ${cmd}`);
    });
    await user.click(composer);
    await user.keyboard("second");
    await user.keyboard("{Enter}");
    await screen.findByTestId("chat-inflight");
    tauri.listeners["handoff:started"]({ payload: { id: "handoff-2", prompt_len: 3072 } });
    tauri.listeners["handoff:output"]({
      payload: { id: "handoff-2", stream: "stdout", chunk: "SECOND REPLY, LONGER" },
    });
    second.resolve(makeOutcome({ id: "handoff-2", receipt: { ok: true, detail: "ok", duration_ms: 2000, stdout: "SECOND REPLY, LONGER", stderr: "" } }));
    await waitFor(() => expect(screen.queryByTestId("chat-inflight")).not.toBeInTheDocument());

    expect(screen.getByTestId("chat-activity-0")).toBeInTheDocument();
    expect(screen.getByTestId("chat-activity-1")).toBeInTheDocument();
    expect(screen.getByTestId("chat-activity-0-prompt-size")).toHaveTextContent("1.0 KB");
    expect(screen.getByTestId("chat-activity-1-prompt-size")).toHaveTextContent("3.0 KB");
    expect(screen.getByTestId("chat-activity-0-output")).toHaveTextContent("FIRST REPLY");
    expect(screen.getByTestId("chat-activity-0-output")).not.toHaveTextContent("SECOND REPLY");
    expect(screen.getByTestId("chat-activity-1-output")).toHaveTextContent("SECOND REPLY, LONGER");
  });
});

describe("palette — blocked sessions (approve/deny, explicit only)", () => {
  it("offers Approve/Deny in the chat when chatting a blocked agent", async () => {
    const user = await renderApp(
      makePayload({
        sessions: [makeSession({ agent_id: "hermes", activity: "idle", blocked: true, session_id: "b-1" })],
      })
    );
    await chooseAgent(user, /Hermes/);
    expect(within(screen.getByTestId("approval-card")).getByText(/Hermes needs your answer/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deny" })).toBeInTheDocument();
  });

  it("approves only on the explicit button press", async () => {
    const user = await renderApp(
      makePayload({
        sessions: [makeSession({ agent_id: "hermes", activity: "idle", blocked: true, session_id: "b-1" })],
      }),
      [],
      { approve_session: { verified: true, message: "Approved — the agent is working again." } }
    );
    await chooseAgent(user, /Hermes/);
    await user.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(tauri.invoke).toHaveBeenCalledWith("approve_session", {
        agentId: "hermes",
        sessionId: "b-1",
        approve: true,
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId("approval-note")).toHaveTextContent(/agent is working again/)
    );
  });

  it("surfaces the fail-soft message instead of claiming success", async () => {
    const user = await renderApp(
      makePayload({
        sessions: [makeSession({ agent_id: "hermes", activity: "idle", blocked: true, session_id: "b-1" })],
      }),
      [],
      {
        approve_session: {
          verified: false,
          message: "Decision sent, but couldn't confirm the agent resumed. Check the terminal.",
        },
      }
    );
    await chooseAgent(user, /Hermes/);
    await user.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() =>
      expect(screen.getByTestId("approval-note")).toHaveTextContent(/couldn't confirm/)
    );
  });

  it("chat shows an approval card with what the agent is asking", async () => {
    const user = await renderApp(
      makePayload({
        sessions: [
          makeSession({
            agent_id: "hermes",
            activity: "idle",
            blocked: true,
            session_id: "b-1",
            blocked_detail: "[permission] approve shell command: deploy?",
          }),
        ],
      })
    );
    await chooseAgent(user, /Hermes/);
    const card = screen.getByTestId("approval-card");
    expect(within(card).getByText(/Hermes needs your answer/)).toBeInTheDocument();
    expect(within(card).getByText(/approve shell command: deploy\?/)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Approve" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeInTheDocument();
  });
});

describe("palette — history and completion actions", () => {
  it("opens a result from history and keeps chatting with that agent", async () => {
    const user = await renderApp(makePayload(), [makeOutcome()]);
    await user.click(screen.getByRole("button", { name: "History" }));
    await waitFor(() => expect(screen.getByTestId("history-list")).toBeInTheDocument());

    await user.click(screen.getByTestId("history-handoff-1"));
    await waitFor(() => expect(screen.getByTestId("result-panel")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Keep chatting/ }));
    await waitFor(() => expect(screen.getByTestId("chat")).toBeInTheDocument());
    expect(screen.getByTestId("chat-agent")).toHaveTextContent("Hermes");
  });

  it("asks again from a result, with the original message in the box", async () => {
    const user = await renderApp(makePayload(), [makeOutcome()]);
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(await screen.findByTestId("history-handoff-1"));
    await user.click(await screen.findByRole("button", { name: "Ask again" }));
    expect(screen.getByTestId("chat-agent")).toHaveTextContent("Hermes");
    expect(screen.getByLabelText("Chat message")).toHaveValue("panic: something exploded");
  });

  it("sends a result's message to another agent from the list", async () => {
    const user = await renderApp(makePayload(), [makeOutcome()]);
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(await screen.findByTestId("history-handoff-1"));
    await user.click(await screen.findByRole("button", { name: "Another agent" }));
    expect(box()).toHaveValue("panic: something exploded");
  });

  it("keeps an unsent message when a result is reused", async () => {
    const user = await renderApp(makePayload(), [makeOutcome()]);
    await user.type(box(), "half a thought");
    await user.keyboard("{Meta>}y{/Meta}");
    await user.click(await screen.findByTestId("history-handoff-1"));
    await user.click(await screen.findByRole("button", { name: "Another agent" }));
    expect(box()).toHaveValue("half a thought\npanic: something exploded");
  });

  it("opens with Command-Y, searches, and opens a result from the keyboard", async () => {
    const other = makeOutcome({
      id: "handoff-2",
      agent_id: "codex",
      agent_name: "Codex",
      receipt: { ok: true, detail: "ok", duration_ms: 900, stdout: "The cache key changed.", stderr: "" },
    });
    const user = await renderApp(makePayload(), [makeOutcome(), other]);
    await user.keyboard("{Meta>}y{/Meta}");
    const search = await screen.findByLabelText("Search history");
    await waitFor(() => expect(search).toHaveFocus());
    await user.type(search, "zzz");
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "cache");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.clear(search);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(await screen.findByTestId("result-panel")).toHaveTextContent("The cache key changed.");
    await user.keyboard("{Escape}");
    expect(await screen.findByLabelText("Search history")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(box()).toBeInTheDocument();
  });

  it("says that history lasts until you quit when it is empty", async () => {
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByTestId("history-list")).toHaveTextContent(/last 10.*until you quit/);
    expect(screen.getByTestId("footer")).not.toHaveTextContent("Open");
  });
});

describe("palette — first-run onboarding (teach by doing)", () => {
  it("presents the welcome on the first open; the shortcut press dismisses it", async () => {
    localStorage.clear();
    const user = await renderApp();
    tauri.listeners["palette:open"]({ payload: null });
    await waitFor(() => expect(screen.getByTestId("welcome")).toBeInTheDocument());
    expect(screen.getByTestId("welcome")).toHaveTextContent("⌘⇧A");

    tauri.listeners["palette:open"]({ payload: null });
    await waitFor(() => expect(screen.queryByTestId("welcome")).not.toBeInTheDocument());
    expect(localStorage.getItem("handover.welcome.seen")).toBe("1");
    expect(screen.getByLabelText("Message")).toBeInTheDocument();
    expect(screen.getByRole("listbox", { name: "Agents" })).toBeInTheDocument();
    void user;
  });

  it("Start dismisses the welcome and it never returns", async () => {
    localStorage.clear();
    const user = await renderApp();
    tauri.listeners["palette:open"]({ payload: null });
    await screen.findByTestId("welcome");
    await user.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.queryByTestId("welcome")).not.toBeInTheDocument());
    expect(localStorage.getItem("handover.welcome.seen")).toBe("1");
    tauri.listeners["palette:open"]({ payload: null });
    expect(screen.queryByTestId("welcome")).not.toBeInTheDocument();
  });

  const found = (over = {}) => ({
    id: "opencode",
    name: "OpenCode",
    description: "",
    command_template: "",
    binary_name: "opencode",
    timeout_secs: 1800,
    detected_path: "/opt/homebrew/bin/opencode",
    configured: false,
    signed_in: null,
    ...over,
  });

  it("lists the agents on this computer and adds one with one press", async () => {
    localStorage.clear();
    const user = await renderApp(makePayload(), [], {
      configure_agent: null,
      available_agents: [found(), found({ id: "omp", name: "Oh My Pi", detected_path: null })],
    });
    tauri.listeners["palette:open"]({ payload: null });
    const welcome = await screen.findByTestId("welcome");
    expect(welcome).toHaveTextContent("Codex");
    await user.click(await screen.findByRole("button", { name: "Add OpenCode" }));
    expect(tauri.invoke).toHaveBeenCalledWith("configure_agent", { id: "opencode", binaryPath: null });
    expect(screen.queryByRole("button", { name: "Add OpenCode" })).not.toBeInTheDocument();
    expect(welcome).toHaveTextContent("OpenCode");
    expect(welcome).not.toHaveTextContent("Oh My Pi");
    // OpenCode's own logo, not the neutral icon. Only light marks get the dark tile.
    expect(welcome.querySelector("img.agent-logo-tile")).toHaveAttribute("src", expect.stringMatching(/svg/));
  });

  it("leads to Settings when no agent was found", async () => {
    localStorage.clear();
    const user = await renderApp(makePayload({ agents: [] }), [], { available_agents: [] });
    tauri.listeners["palette:open"]({ payload: null });
    const welcome = await screen.findByTestId("welcome");
    await user.click(within(welcome).getByRole("button", { name: "Open Settings" }));
    expect(tauri.invoke).toHaveBeenCalledWith("open_settings_window", { tab: "agents" });
  });
});

describe("palette — a conversation survives leaving it while the agent works", () => {
  const codexReply = () =>
    makeOutcome({
      agent_id: "codex",
      agent_name: "Codex",
      receipt: { ok: true, detail: "ok", duration_ms: 900, stdout: "Codex answer.", stderr: "" },
    });

  /** Sends one message to Codex and leaves it unanswered. */
  async function sendToCodex() {
    localStorage.setItem(WELCOME_STORAGE_KEY, "1");
    const pending = deferred<unknown>();
    const user = await renderApp(makePayload(), [], { send_handoff: pending.promise });
    await chooseAgent(user, /Codex/);
    await user.type(screen.getByLabelText("Chat message"), "why did it fail?{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(1));
    const reply = async () => {
      pending.resolve(codexReply());
      await waitFor(() =>
        expect(tauri.invoke.mock.calls.some((c) => c[0] === "notify_result")).toBe(true)
      );
    };
    return { user, reply };
  }

  async function backToList(user: ReturnType<typeof userEvent.setup>) {
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByLabelText("Message")).toBeInTheDocument());
  }

  afterEach(() => localStorage.clear());

  it("stays on the agent list when the reply lands after Escape", async () => {
    const { user, reply } = await sendToCodex();
    await backToList(user);
    await reply();
    expect(screen.getByLabelText("Message")).toBeInTheDocument();
    expect(screen.getByRole("listbox", { name: "Agents" })).toBeInTheDocument();
  });

  it("shows the reply when you return to that agent", async () => {
    const { user, reply } = await sendToCodex();
    await backToList(user);
    await reply();
    await chooseAgent(user, /Codex/);
    expect(screen.getByTestId("chat-reply")).toHaveTextContent("Codex answer.");
  });

  it("still shows the message in flight when you return before the reply", async () => {
    const { user } = await sendToCodex();
    await backToList(user);
    await chooseAgent(user, /Codex/);
    expect(screen.getByTestId("chat-inflight")).toHaveTextContent("why did it fail?");
  });

  it("never puts one agent's reply in another agent's chat", async () => {
    const { user, reply } = await sendToCodex();
    await backToList(user);
    await chooseAgent(user, /Hermes/);
    await reply();
    expect(screen.getByTestId("chat-agent")).toHaveTextContent("Hermes");
    expect(screen.getByTestId("chat")).not.toHaveTextContent("Codex answer.");
  });

  it("routes live output to the agent that produced it", async () => {
    const { user } = await sendToCodex();
    tauri.listeners["handoff:started"]({
      payload: { id: "handoff-c", agent_id: "codex", prompt_len: 10 },
    });
    await backToList(user);
    await chooseAgent(user, /Hermes/);
    await user.type(screen.getByLabelText("Chat message"), "hi{Enter}");
    await waitFor(() => expect(sentCalls()).toHaveLength(2));
    tauri.listeners["handoff:started"]({
      payload: { id: "handoff-h", agent_id: "hermes", prompt_len: 10 },
    });
    tauri.listeners["handoff:output"]({
      payload: { id: "handoff-c", stream: "stdout", chunk: "FROM CODEX" },
    });
    tauri.listeners["handoff:output"]({
      payload: { id: "handoff-h", stream: "stdout", chunk: "FROM HERMES" },
    });
    await waitFor(() =>
      expect(screen.getByTestId("chat-activity-output")).toHaveTextContent(/^FROM HERMES$/)
    );
    await backToList(user);
    await chooseAgent(user, /Codex/);
    expect(screen.getByTestId("chat-activity-output")).toHaveTextContent(/^FROM CODEX$/);
  });

  it("keeps the conversation when the hotkey is pressed while waiting", async () => {
    const { reply } = await sendToCodex();
    tauri.invoke.mockClear();
    tauri.listeners["palette:open"]({});
    await waitFor(() =>
      expect(tauri.invoke.mock.calls.some((c) => c[0] === "palette_payload")).toBe(true)
    );
    await reply();
    await waitFor(() =>
      expect(screen.getByTestId("chat-reply")).toHaveTextContent("Codex answer.")
    );
  });

  it("opens on a reply that landed while the palette was in the background", async () => {
    const { reply } = await sendToCodex();
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await reply();
    await screen.findByTestId("chat-reply");
    focus.mockRestore();
    tauri.invoke.mockClear();
    tauri.listeners["palette:open"]({});
    await waitFor(() =>
      expect(tauri.invoke.mock.calls.some((c) => c[0] === "recent_handoffs")).toBe(true)
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId("chat-reply")).toHaveTextContent("Codex answer.");
  });

  it("keeps a reply that lands while you are looking at history", async () => {
    const { user, reply } = await sendToCodex();
    await user.keyboard("{Meta>}y{/Meta}");
    await screen.findByTestId("history-list");
    await reply();
    await user.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByLabelText("Message")).toBeInTheDocument());
    await chooseAgent(user, /Codex/);
    expect(screen.getByTestId("chat-reply")).toHaveTextContent("Codex answer.");
  });

  it("returns to the whole conversation from one of its results", async () => {
    const answer = makeOutcome({ session_id: "s-1" });
    const user = await renderApp(makePayload(), [answer], { send_handoff: answer });
    await chooseAgent(user, /Hermes/);
    for (const n of [1, 2]) {
      await user.type(screen.getByLabelText("Chat message"), "again{Enter}");
      await waitFor(() => expect(screen.getAllByTestId("chat-reply")).toHaveLength(n));
    }
    await user.keyboard("{Meta>}y{/Meta}");
    await user.click(await screen.findByTestId("history-handoff-1"));
    await user.click(await screen.findByRole("button", { name: /Keep chatting/ }));
    expect(await screen.findAllByTestId("chat-reply")).toHaveLength(2);
  });

  it("times the wait from the send, not from opening the chat", async () => {
    const pending = deferred<unknown>();
    const user = await renderApp(makePayload(), [], { send_handoff: pending.promise });
    await chooseAgent(user, /Codex/);
    const realNow = Date.now;
    await user.type(screen.getByLabelText("Chat message"), "hello");
    // The chat has been open for a minute before the message goes out.
    const spy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 60_000);
    try {
      await user.keyboard("{Enter}");
      await screen.findByTestId("chat-inflight");
      await new Promise((r) => setTimeout(r, 1200));
      expect(screen.getByTestId("chat-agent")).toHaveTextContent("Working, 0:01");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("palette — small interaction fixes", () => {
  it("does not send while an input method is still composing", async () => {
    const user = await renderApp(makePayload(), [], { send_handoff: makeOutcome() });
    await chooseAgent(user, /Codex/);
    const composer = screen.getByLabelText("Chat message");
    await user.type(composer, "にほん");
    fireEvent.keyDown(composer, { key: "Enter", isComposing: true });
    fireEvent.keyDown(composer, { key: "Enter", keyCode: 229 }); // WebKit's commit key
    expect(composer).toHaveValue("にほん");
    expect(sentCalls()).toHaveLength(0);
  });

  it("copies the whole cleaned reply from a result, not just its first line", async () => {
    const user = await renderApp(makePayload(), [makeOutcome()]);
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(await screen.findByTestId("history-handoff-1"));
    await user.click(await screen.findByRole("button", { name: "Copy answer" }));
    expect(tauri.invoke).toHaveBeenCalledWith("copy_text", {
      text: "Fixed the panic by adding a null check.\nDone.",
    });
  });
});
