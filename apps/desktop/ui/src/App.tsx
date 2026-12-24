import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { AgentLogo, HandoverMark, Icon } from "./Icons";
import { isComposing } from "./lib/keys";
import { usePaletteSize } from "./lib/usePaletteSize";
import AgentPicker, { isAgentRunning, type PickerGroup, type PickerItem } from "./components/AgentPicker";
import ChatView from "./components/ChatView";
import ErrorState from "./components/ErrorState";
import HistoryList from "./components/HistoryList";
import ResultPanel from "./components/ResultPanel";
import ShortcutSheet from "./components/ShortcutSheet";
import WelcomeOverlay from "./components/WelcomeOverlay";
import { captureSnippet, byteLength, cleanReply, failureMessage, fmtDuration, outcomeTitle, replySnippet, truncate } from "./lib/format";
import {
  approveSession,
  clearHistory,
  configureAgent,
  copyText,
  getAvailableAgents,
  getPalettePayload,
  getRecentHandoffs,
  hidePalette,
  listen,
  notifyResult,
  openSettingsWindow,
  readDroppedFiles,
  sendHandoff,
  stopHandoff,
} from "./lib/tauri";
import type {
  Action,
  AgentMeta,
  AgentMetaStatus,
  ApprovalResult,
  Capture,
  ChatThread,
  ChatTurn,
  DroppedFile,
  GalleryAgent,
  HandoffActivity,
  HandoffPhase,
  LiveSession,
  PalettePayload,
  PaletteStep,
  PendingSend,
  SendOutcome,
} from "./lib/types";
import { WELCOME_STORAGE_KEY } from "./lib/types";

/** Chat messages are delivered verbatim via the `ask` action template — the
 *  palette never shows action buttons, so a static fallback keeps sends
 *  working even if the daemon ever returns an action list without `ask`. */
const ASK_ACTION: Action = {
  id: "ask",
  name: "Ask",
  description: "Analyze the provided context and tell me what you recommend.",
  prompt_template: "",
};

/** How often the visible sheet re-reads agent/process status from the daemon. */
export const STATUS_POLL_MS = 4000;

/** Output idle for this long and the handoff reads as "Wrapping up". */
const WRAPPING_IDLE_MS = 3000;

/** Delay from send to the first output chunk, once there is one. */
function firstResponseMs(p: PendingSend): number | null {
  return p.firstChunkAt === null ? null : Math.max(0, p.firstChunkAt - p.startedAt);
}

function sendPhase(p: PendingSend, now: number): HandoffPhase {
  if (p.lastChunkAt === null) return "sending";
  return now - p.lastChunkAt > WRAPPING_IDLE_MS ? "wrapping" : "responding";
}

/** First available agent index in the flat picker list (0 when none are available). */
function firstSelectableIndex(list: PickerItem[]): number {
  const idx = list.findIndex((it) => it.agent.status.available);
  return idx >= 0 ? idx : 0;
}

/** Moves the picker highlight, skipping unavailable rows when possible. */
function moveHighlight(list: PickerItem[], current: number, delta: 1 | -1): number {
  if (list.length === 0) return 0;
  const anyAvailable = list.some((it) => it.agent.status.available);
  if (!anyAvailable) return (current + delta + list.length) % list.length;
  for (let offset = 1; offset <= list.length; offset++) {
    const next = (current + delta * offset + list.length) % list.length;
    if (list[next].agent.status.available) return next;
  }
  return current;
}

export default function App() {
  const [step, setStep] = useState<PaletteStep>("loading");
  const [payload, setPayload] = useState<PalettePayload | null>(null);
  const [outcome, setOutcome] = useState<SendOutcome | null>(null);
  const [errorText, setErrorText] = useState("");
  const [history, setHistory] = useState<SendOutcome[]>([]);
  const [fromHistory, setFromHistory] = useState(false);
  /** Session order of recently used agent ids, most recent first. */
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  /** Conversations by agent id. An idle one is dropped when you leave it; one
   *  still waiting for (or holding an unseen) reply is kept to come back to. */
  const [threads, setThreads] = useState<Record<string, ChatThread>>({});
  const threadsRef = useRef(threads);
  const threadKeyRef = useRef(0);
  /** The agent whose conversation is open in the chat view. */
  const [chatAgentId, setChatAgentId] = useState<string | null>(null);
  const chatAgentIdRef = useRef<string | null>(null);
  /** Composer prefill — dropped context. */
  const [draft, setDraft] = useState("");
  const [draftSignal, setDraftSignal] = useState(0);
  /** First-run onboarding overlay. */
  const [showWelcome, setShowWelcome] = useState(false);
  const [welcomeGallery, setWelcomeGallery] = useState<GalleryAgent[]>([]);
  /** The keyboard cheat-sheet overlay. */
  const [showShortcuts, setShowShortcuts] = useState(false);
  /** Drag-over overlay + error state. */
  const [dragActive, setDragActive] = useState(false);
  const [dropError, setDropError] = useState("");
  /** In-flight approval state + note. */
  const [approvingAgent, setApprovingAgent] = useState<string | null>(null);
  const [approvalNote, setApprovalNote] = useState<{
    agentId: string;
    result: ApprovalResult;
  } | null>(null);

  /** Top filter input for the always-unfolded agent picker. */
  const filterInputRef = useRef<HTMLInputElement>(null);
  const [filterQuery, setFilterQuery] = useState("");
  /** Highlighted agent by id, so a re-sort never moves it to another agent. */
  const [highlightId, setHighlightId] = useState<string | null>(null);

  /** Compact pop-up agent switcher inside the chat header. */
  const chatSwitcherRef = useRef<HTMLDivElement>(null);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);

  const generationRef = useRef(0);
  const stepRef = useRef<PaletteStep>(step);
  const welcomePendingRef = useRef<boolean | null>(null);
  const showWelcomeRef = useRef(false);
  const setWelcome = useCallback((v: boolean) => {
    showWelcomeRef.current = v;
    setShowWelcome(v);
  }, []);
  const dragDepthRef = useRef(0);

  const welcomePending = useCallback((): boolean => {
    if (welcomePendingRef.current === null) {
      let seen = false;
      try {
        seen = !!localStorage.getItem(WELCOME_STORAGE_KEY);
      } catch {
        /* storage unavailable — treat as seen */
      }
      welcomePendingRef.current = !seen;
    }
    return welcomePendingRef.current;
  }, []);

  useEffect(() => {
    stepRef.current = step;
  }, [step]);

  // Mirrored in a ref: replies and streamed output land outside React's
  // render cycle and must see the current conversations.
  const updateThreads = useCallback(
    (fn: (t: Record<string, ChatThread>) => Record<string, ChatThread>) => {
      threadsRef.current = fn(threadsRef.current);
      setThreads(threadsRef.current);
    },
    []
  );

  const patchThread = useCallback(
    (key: number, fn: (t: ChatThread) => ChatThread) =>
      updateThreads((all) => {
        const id = Object.keys(all).find((k) => all[k].key === key);
        return id === undefined ? all : { ...all, [id]: fn(all[id]) };
      }),
    [updateThreads]
  );

  const patchPending = useCallback(
    (match: (t: ChatThread) => boolean, fn: (p: PendingSend) => PendingSend) => {
      const t = Object.values(threadsRef.current).find((x) => x.pending && match(x));
      if (t) patchThread(t.key, (x) => (x.pending ? { ...x, pending: fn(x.pending) } : x));
    },
    [patchThread]
  );

  /** Closes the open conversation, forgetting it unless a reply is still due. */
  const leaveChat = useCallback(() => {
    const id = chatAgentIdRef.current;
    chatAgentIdRef.current = null;
    setChatAgentId(null);
    if (id === null) return;
    const t = threadsRef.current[id];
    const unseen = t?.unread && stepRef.current !== "chat";
    if (t?.pending || unseen) return;
    updateThreads(({ [id]: _left, ...rest }) => rest);
  }, [updateThreads]);

  /** Opens an agent's kept conversation, or starts the given one. */
  const openChat = useCallback(
    (agent: AgentMeta, fresh: Pick<ChatThread, "turns" | "sessionId" | "sessionExplicit">) => {
      if (chatAgentIdRef.current !== agent.id) leaveChat();
      updateThreads((all) => {
        const kept = all[agent.id];
        const thread =
          kept && (kept.pending || kept.unread)
            ? { ...kept, unread: false }
            : { ...fresh, key: ++threadKeyRef.current, agent, pending: null, unread: false };
        return { ...all, [agent.id]: thread };
      });
      chatAgentIdRef.current = agent.id;
      setChatAgentId(agent.id);
      setChatMenuOpen(false);
      setStep("chat");
    },
    [leaveChat, updateThreads]
  );

  const openSettings = useCallback(() => {
    void openSettingsWindow().catch(() => undefined);
  }, []);

  const refresh = useCallback(async () => {
    const openId = stepRef.current === "chat" ? chatAgentIdRef.current : null;
    const open = openId === null ? undefined : threadsRef.current[openId];
    const keepChat = !!open && (open.pending !== null || open.unread);
    if (!keepChat) generationRef.current += 1;
    try {
      const [p, h] = await Promise.all([getPalettePayload(), getRecentHandoffs()]);
      setPayload(p);
      setHistory(h);
      setRecentIds((cur) => {
        const fromHistory = [...new Set(h.map((o) => o.agent_id))];
        return [...fromHistory, ...cur.filter((id) => !fromHistory.includes(id))].slice(0, 5);
      });
      if (keepChat) {
        // Mid-conversation: come back to it instead of resetting the palette.
        patchThread(open.key, (t) => ({ ...t, unread: false }));
        return;
      }
      setDraft("");
      setDraftSignal((n) => n + 1);
      setFilterQuery("");
      setHighlightId(null);
      setChatMenuOpen(false);
      setOutcome(null);
      setErrorText("");
      setFromHistory(false);
      setShowShortcuts(false);
      setDropError("");
      setApprovingAgent(null);
      setApprovalNote(null);
      leaveChat();
      setStep("home");
      requestAnimationFrame(() => filterInputRef.current?.focus());
    } catch (e) {
      setErrorText(String(e));
      setStep("error");
    }
  }, [leaveChat, patchThread]);

  const dismissWelcome = useCallback(() => {
    try {
      localStorage.setItem(WELCOME_STORAGE_KEY, "1");
    } catch {
      /* storage unavailable */
    }
    welcomePendingRef.current = false;
    setWelcome(false);
    requestAnimationFrame(() => filterInputRef.current?.focus());
  }, [setWelcome]);

  const onPaletteOpen = useCallback(() => {
    if (showWelcomeRef.current) {
      dismissWelcome();
      void refresh();
    } else if (welcomePending()) {
      welcomePendingRef.current = false;
      setWelcome(true);
      getAvailableAgents()
        .then(setWelcomeGallery)
        .catch(() => setWelcomeGallery([]));
    } else {
      void refresh();
    }
  }, [refresh, welcomePending, dismissWelcome, setWelcome]);

  const openHistory = useCallback(async (handoffId?: string) => {
    try {
      const h = await getRecentHandoffs();
      setHistory(h);
      const entry = handoffId ? h.find((o) => o.id === handoffId) : undefined;
      if (entry) {
        setOutcome(entry);
        setFromHistory(true);
        setStep("done");
      } else {
        setFromHistory(false);
        setOutcome(null);
        setStep("history");
      }
    } catch (e) {
      setErrorText(String(e));
      setStep("error");
    }
  }, []);

  const hide = useCallback(() => {
    void hidePalette();
  }, []);

  // Click-outside closes the compact chat agent switcher popover.
  useEffect(() => {
    if (!chatMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!chatSwitcherRef.current?.contains(e.target as Node)) {
        setChatMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [chatMenuOpen]);

  const chatThread = chatAgentId === null ? undefined : threads[chatAgentId];
  const chatAgent = chatThread?.agent ?? null;
  const pendingSend = chatThread?.pending ?? null;
  const waiting = step === "chat" && pendingSend !== null;

  // Ticks the elapsed timer and phase while a visible handoff is running.
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [waiting, pendingSend?.startedAt]);

  // Live process lights: surgical payload refresh while the palette is open.
  useEffect(() => {
    if (step !== "home" && step !== "chat") return;
    const ms =
      (window as unknown as { __handoverStatusPollMs?: number })
        .__handoverStatusPollMs ?? STATUS_POLL_MS;
    const id = window.setInterval(() => {
      void getPalettePayload()
        .then((p) => setPayload(p))
        .catch(() => undefined);
    }, ms);
    return () => window.clearInterval(id);
  }, [step]);

  const notify = useCallback((title: string, body: string) => {
    void notifyResult(title, body).catch(() => undefined);
  }, []);

  const handleApprove = useCallback(
    async (agent: AgentMeta, session: LiveSession, approve: boolean) => {
      setApprovingAgent(agent.id);
      setApprovalNote(null);
      try {
        const result = await approveSession(agent.id, session.session_id, approve);
        setApprovalNote({ agentId: agent.id, result });
      } catch (e) {
        setApprovalNote({
          agentId: agent.id,
          result: { verified: false, message: String(e) },
        });
      } finally {
        setApprovingAgent(null);
      }
    },
    []
  );

  // -------------------------------------------------------------------------
  // Drag & drop capture
  // -------------------------------------------------------------------------

  const captureFromDroppedFiles = useCallback(
    (files: DroppedFile[]): { capture?: Capture; error?: string } => {
      const usable = files.filter((f) => f.kind === "text" || f.kind === "image");
      const unusable = files.filter((f) => f.kind !== "text" && f.kind !== "image");
      if (usable.length === 0) {
        const reasons = unusable
          .map((f) => `${f.name}: ${f.note ?? "not readable"}`)
          .join("; ");
        return {
          error: `Couldn't read the dropped file${files.length > 1 ? "s" : ""} — ${reasons}`,
        };
      }
      const stamp = new Date().toISOString();
      if (usable.length === 1) {
        const f = usable[0];
        const capture: Capture = {
          id: "",
          timestamp: stamp,
          source: { type: "file" },
          content:
            f.kind === "image"
              ? { type: "image", text: null, path: f.path }
              : { type: "file", text: f.text ?? null, path: f.path },
          metadata: { dropped: "true", file: f.name, size: String(f.size) },
        };
        return { capture };
      }
      const items = usable.map((f) =>
        f.kind === "image" ? `Attached image: ${f.path}` : `File: ${f.path}\n\n${f.text ?? ""}`
      );
      return {
        capture: {
          id: "",
          timestamp: stamp,
          source: { type: "file" },
          content: { type: "mixed", text: null, items },
          metadata: { dropped: "true", files: String(usable.length) },
        },
      };
    },
    []
  );

  const installDroppedCapture = useCallback((capture: Capture) => {
    setDraft(captureSnippet(capture));
    setDraftSignal((n) => n + 1);
    setDropError("");
  }, []);

  const applyDroppedFiles = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return;
      try {
        const files = await readDroppedFiles(paths);
        const { capture, error } = captureFromDroppedFiles(files);
        if (error) {
          setDropError(error);
          return;
        }
        if (capture) installDroppedCapture(capture);
      } catch (e) {
        setDropError(String(e));
      }
    },
    [captureFromDroppedFiles, installDroppedCapture]
  );

  const applyDroppedText = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text) return;
      installDroppedCapture({
        id: "",
        timestamp: new Date().toISOString(),
        source: { type: "manual", application: "Drag & drop" },
        content: { type: "text", text },
        metadata: { dropped: "true" },
      });
    },
    [installDroppedCapture]
  );

  const onDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  }, []);
  const onDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    setDragActive(true);
  }, []);
  const onDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  }, []);
  const onDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragActive(false);
      const text = e.dataTransfer?.getData("text/plain") ?? "";
      if (text.trim()) applyDroppedText(text);
    },
    [applyDroppedText]
  );

  useEffect(() => {
    const unlisteners: (() => void)[] = [];
    listen("palette:open", onPaletteOpen).then((fn) => unlisteners.push(fn));
    listen("palette:history", () => openHistory()).then((fn) => unlisteners.push(fn));
    listen("palette:handoff", (e) => openHistory(e.payload as string)).then((fn) =>
      unlisteners.push(fn)
    );
    listen<{ id: string; stream: string; chunk: string }>("handoff:output", (e) => {
      const { id, stream, chunk } = e.payload;
      const at = Date.now();
      patchPending(
        (t) => t.pending?.handoffId === id,
        (p) => ({
          ...p,
          live: (p.live + chunk).slice(-500_000),
          reply: stream === "stdout" ? (p.reply + chunk).slice(-500_000) : p.reply,
          firstChunkAt: p.firstChunkAt ?? at,
          lastChunkAt: at,
        })
      );
    }).then((fn) => unlisteners.push(fn));
    listen<{ id: string; agent_id?: string | null; prompt_len: number }>(
      "handoff:started",
      (e) => {
        const { id, agent_id, prompt_len } = e.payload;
        const agentId = agent_id ?? chatAgentIdRef.current;
        // Stop was pressed before there was an id to stop.
        const pending = agentId ? threadsRef.current[agentId]?.pending : null;
        if (pending?.stopping && pending.handoffId === null) void stopHandoff(id);
        patchPending(
          (t) => t.agent.id === agentId && t.pending?.handoffId === null,
          (p) => ({ ...p, handoffId: id, promptBytes: prompt_len })
        );
      }
    ).then((fn) => unlisteners.push(fn));
    listen("tauri://drag-enter", () => setDragActive(true)).then((fn) =>
      unlisteners.push(fn)
    );
    listen("tauri://drag-leave", () => setDragActive(false)).then((fn) =>
      unlisteners.push(fn)
    );
    listen<{ paths: string[] }>("tauri://drag-drop", (e) => {
      dragDepthRef.current = 0;
      setDragActive(false);
      void applyDroppedFiles(e.payload.paths ?? []);
    }).then((fn) => unlisteners.push(fn));
    refresh();
    return () => {
      unlisteners.forEach((fn) => fn());
    };
  }, [refresh, openHistory, onPaletteOpen, applyDroppedFiles, patchPending]);

  // -------------------------------------------------------------------------
  // Agent grouping + filtering
  // -------------------------------------------------------------------------

  const orderedAgents = useMemo((): AgentMetaStatus[] => {
    if (!payload) return [];
    const rank = (a: AgentMetaStatus): number => {
      const ri = recentIds.indexOf(a.meta.id);
      if (ri >= 0) return ri;
      return a.meta.id === payload.default_agent_id ? 10 : 11;
    };
    return [...payload.agents].sort(
      (a, b) => rank(a) - rank(b) || a.meta.name.localeCompare(b.meta.name)
    );
  }, [payload, recentIds]);

  const sessionsByAgent = useMemo(() => {
    const m = new Map<string, LiveSession>();
    for (const s of payload?.sessions ?? []) {
      if (!m.has(s.agent_id)) m.set(s.agent_id, s);
    }
    return m;
  }, [payload]);

  /** Full grouped list (used by the chat switcher and as the filter base). */
  const allItems = useMemo((): PickerItem[] => {
    return orderedAgents.map((a) => ({
      agent: a,
      session: sessionsByAgent.get(a.meta.id) ?? null,
    }));
  }, [orderedAgents, sessionsByAgent]);

  /** Filtered grouped list for the always-unfolded home picker. */
  const pickerGroups = useMemo((): PickerGroup[] => {
    if (!payload) return [];
    const q = filterQuery.trim().toLowerCase();
    const running: PickerItem[] = [];
    const available: PickerItem[] = [];
    const missing: PickerItem[] = [];
    for (const a of orderedAgents) {
      if (q) {
        const hay = `${a.meta.name} ${a.meta.id} ${a.meta.description}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const session = sessionsByAgent.get(a.meta.id) ?? null;
      const runningNow = !!a.status.running || session?.activity === "working";
      if (runningNow) running.push({ agent: a, session });
      else if (a.status.available) available.push({ agent: a, session });
      else missing.push({ agent: a, session });
    }
    const groups: PickerGroup[] = [];
    if (running.length) groups.push({ label: "Running now", items: running });
    if (available.length) groups.push({ label: "Available", items: available });
    if (missing.length) groups.push({ label: "Not found", items: missing });
    return groups;
  }, [payload, orderedAgents, sessionsByAgent, filterQuery]);

  const pickerItems = useMemo(() => pickerGroups.flatMap((g) => g.items), [pickerGroups]);

  const highlightedAt = pickerItems.findIndex(
    (it) => it.agent.meta.id === highlightId && it.agent.status.available
  );
  const highlight = highlightedAt >= 0 ? highlightedAt : firstSelectableIndex(pickerItems);
  const setHighlight = useCallback(
    (i: number) => setHighlightId(pickerItems[i]?.agent.meta.id ?? null),
    [pickerItems]
  );

  // -------------------------------------------------------------------------
  // Send (chat)
  // -------------------------------------------------------------------------

  const sendChatMessage = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      const id = chatAgentIdRef.current;
      const thread = id === null ? undefined : threadsRef.current[id];
      if (!text || !thread || thread.pending) return;
      const { key, agent } = thread;
      const action = payload?.actions.find((a) => a.id === "ask") ?? ASK_ACTION;
      const capture: Capture = {
        id: "",
        timestamp: new Date().toISOString(),
        source: { type: "manual", application: "handover" },
        content: { type: "text", text },
        metadata: { chat: "true" },
      };
      setDraft("");
      const startedAt = Date.now();
      patchThread(key, (t) => ({
        ...t,
        pending: {
          text,
          startedAt,
          handoffId: null,
          promptBytes: null,
          firstChunkAt: null,
          lastChunkAt: null,
          live: "",
          reply: "",
          stopping: false,
        },
      }));
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      let res: SendOutcome;
      try {
        res = await sendHandoff(
          action.id,
          agent.id,
          capture,
          thread.sessionExplicit ? thread.sessionId : null
        );
        setRecentIds((cur) => [agent.id, ...cur.filter((x) => x !== agent.id)].slice(0, 5));
      } catch (e) {
        res = {
          id: `chat-${Date.now()}`,
          ok: false,
          agent_id: agent.id,
          agent_name: agent.name,
          action_id: action.id,
          capture,
          created_at: new Date().toISOString(),
          prompt: "",
          receipt: null,
          error: String(e),
        };
      }

      // The reply belongs to the conversation that asked, wherever the user is
      // now. It never changes what is on screen.
      const watching =
        stepRef.current === "chat" &&
        chatAgentIdRef.current === agent.id &&
        document.hasFocus();
      patchThread(key, (t) => {
        const turn: ChatTurn = {
          prompt: res.prompt,
          outcome: res,
          promptBytes: t.pending?.promptBytes ?? null,
          firstResponseMs: t.pending ? firstResponseMs(t.pending) : null,
        };
        const adopted = res.ok || res.stopped ? res.session_id : null;
        return {
          ...t,
          turns: [...t.turns, turn],
          pending: null,
          unread: !watching,
          sessionId: adopted ?? t.sessionId,
          sessionExplicit: adopted ? true : t.sessionExplicit,
        };
      });

      if (res.ok) {
        const dur = res.receipt ? ` in ${fmtDuration(res.receipt.duration_ms)}` : "";
        const firstLine = replySnippet(res);
        const replyBit = firstLine ? ` - ${truncate(firstLine, 140)}` : "";
        notify("Handover", `${res.agent_name} completed${dur}${replyBit}`);
      } else if (!res.stopped) {
        notify("Handover — handoff failed", failureMessage(res));
      }
    },
    [payload, notify, patchThread]
  );

  const stopChat = useCallback(() => {
    const pending = threadsRef.current[chatAgentIdRef.current ?? ""]?.pending;
    if (!pending || pending.stopping) return;
    patchPending(
      (t) => t.pending === pending,
      (p) => ({ ...p, stopping: true })
    );
    if (pending.handoffId) void stopHandoff(pending.handoffId);
  }, [patchPending]);

  const chooseAgent = useCallback(
    ({ agent, session }: PickerItem) => {
      if (!agent.status.available) return;
      setFilterQuery("");
      openChat(agent.meta, {
        turns: [],
        sessionId: session?.session_id ?? null,
        sessionExplicit: false,
      });
    },
    [openChat]
  );

  const enterChat = useCallback(() => {
    if (!outcome) return;
    // Still holding the conversation this result came from? Return to all of it.
    const held = threadsRef.current[outcome.agent_id];
    const same = !!held?.sessionId && held.sessionId === outcome.session_id;
    openChat(
      { id: outcome.agent_id, name: outcome.agent_name, description: "", kind: "command" },
      {
        turns: same ? held.turns : [{ prompt: outcome.prompt, outcome }],
        sessionId: outcome.session_id ?? null,
        sessionExplicit: true,
      }
    );
  }, [outcome, openChat]);

  // -------------------------------------------------------------------------
  // Navigation / history
  // -------------------------------------------------------------------------

  const goHome = useCallback(() => {
    setStep("home");
    leaveChat();
    setChatMenuOpen(false);
    setFilterQuery("");
    setHighlightId(null);
    setFromHistory(false);
    requestAnimationFrame(() => filterInputRef.current?.focus());
  }, [leaveChat]);

  const goHistory = useCallback(() => {
    setChatMenuOpen(false);
    setStep("history");
    setFromHistory(false);
  }, []);

  const openHistoryEntry = useCallback((o: SendOutcome) => {
    setOutcome(o);
    setFromHistory(true);
    setStep("done");
  }, []);

  const retryFromHistory = useCallback(
    (o: SendOutcome) => {
      setDraft(captureSnippet(o.capture ?? null) ?? "");
      setDraftSignal((n) => n + 1);
      openChat(
        { id: o.agent_id, name: o.agent_name, description: "", kind: "command" },
        { turns: [], sessionId: o.session_id ?? null, sessionExplicit: true }
      );
    },
    [openChat]
  );

  const resendWithAnotherFromHistory = useCallback(
    (o: SendOutcome) => {
      setDraft(captureSnippet(o.capture ?? null) ?? "");
      setDraftSignal((n) => n + 1);
      goHome();
    },
    [goHome]
  );

  const clearAllHistory = useCallback(async () => {
    try {
      await clearHistory();
      setHistory([]);
    } catch (e) {
      setErrorText(String(e));
      setStep("error");
    }
  }, []);

  // Pin the highlight to an agent as soon as there is a list, so a later
  // re-sort can't slide a different agent under Enter.
  useEffect(() => {
    const id = pickerItems[highlight]?.agent.meta.id ?? null;
    if (id !== highlightId) setHighlightId(id);
  }, [pickerItems, highlight, highlightId]);

  const focusBeforeSheetRef = useRef<Element | null>(null);
  const openShortcuts = useCallback(() => {
    focusBeforeSheetRef.current = document.activeElement;
    setShowShortcuts(true);
  }, []);
  const closeShortcuts = useCallback(() => {
    setShowShortcuts(false);
    const el = focusBeforeSheetRef.current;
    requestAnimationFrame(() => {
      if (el instanceof HTMLElement && el !== document.body && el.isConnected) el.focus();
      else filterInputRef.current?.focus();
    });
  }, []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (isComposing(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        openSettings();
        return;
      }
      if (showWelcome) {
        if (e.key === "Escape") hide();
        else if (e.key === "Enter") dismissWelcome();
        return;
      }
      if (showShortcuts) {
        if (e.key === "Escape") closeShortcuts();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (e.key === "?") {
        // The filter always holds focus on the list, so an empty one counts as
        // "not typing" — no agent name starts with "?".
        const typing =
          (target?.tagName === "INPUT" && (target as HTMLInputElement).value !== "") ||
          target?.tagName === "TEXTAREA";
        if (!typing) {
          e.preventDefault();
          openShortcuts();
          return;
        }
      }
      if (e.key === "Escape") {
        if (step === "home" && filterQuery) {
          e.preventDefault();
          setFilterQuery("");
          setHighlightId(null);
        } else if (step === "chat" && chatMenuOpen) {
          e.preventDefault();
          setChatMenuOpen(false);
        } else if (step === "chat") {
          e.preventDefault();
          goHome();
        } else if (step === "done" && fromHistory) {
          e.preventDefault();
          setStep("history");
        } else {
          hide();
        }
        return;
      }

      if (target?.tagName === "TEXTAREA") return;

      if (step === "home") {
        const list = pickerItems;
        if (list.length === 0) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setHighlight(moveHighlight(list, highlight, 1));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setHighlight(moveHighlight(list, highlight, -1));
        } else if (e.key === "Enter" && target?.tagName !== "BUTTON") {
          e.preventDefault();
          chooseAgent(list[highlight]);
        }
      }
    },
    [
      step,
      filterQuery,
      chatMenuOpen,
      pickerItems,
      highlight,
      setHighlight,
      openShortcuts,
      closeShortcuts,
      chooseAgent,
      goHome,
      hide,
      openSettings,
      fromHistory,
      showWelcome,
      showShortcuts,
      dismissWelcome,
    ]
  );

  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onKeyDown]);

  // -------------------------------------------------------------------------
  // Actions on results / history
  // -------------------------------------------------------------------------

  const copyText_ = useCallback((text: string) => {
    if (text) void copyText(text);
  }, []);

  const copyPrompt = useCallback(() => {
    if (outcome?.prompt) copyText_(outcome.prompt);
  }, [outcome, copyText_]);

  const copyReply = useCallback(() => {
    copyText_(cleanReply(outcome?.receipt?.stdout ?? ""));
  }, [outcome, copyText_]);

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  const activity: HandoffActivity | null = pendingSend && {
    phase: sendPhase(pendingSend, now),
    promptBytes: pendingSend.promptBytes,
    firstResponseMs: firstResponseMs(pendingSend),
    outputBytes: byteLength(pendingSend.live),
    output: pendingSend.live,
  };
  const elapsed = pendingSend
    ? Math.max(0, Math.floor((now - pendingSend.startedAt) / 1000))
    : 0;

  const chatLiveSession = chatAgent ? sessionsByAgent.get(chatAgent.id) ?? null : null;
  const chatAgentStatus = chatAgent
    ? payload?.agents.find((a) => a.meta.id === chatAgent.id)
    : undefined;
  const chatIsRunning =
    !!chatAgentStatus?.status.running || chatLiveSession?.activity === "working";

  const paletteRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const sizeMode: "home" | "panel" =
    (step === "home" || step === "loading") && !dragActive && !showWelcome && !showShortcuts
      ? "home"
      : "panel";
  usePaletteSize(paletteRef, cardRef, sizeMode);

  return (
    <div
      ref={paletteRef}
      className={`palette${dragActive ? " dropping" : ""}${sizeMode === "home" ? " home-mode" : ""}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="palette-stack">
        <div className="palette-card" ref={cardRef}>
          {dragActive && (
            <div className="drop-overlay" data-testid="drop-overlay">
              <div className="drop-card">
                <Icon name="file" size={22} />
                <span className="drop-title">Drop to capture</span>
                <span className="drop-sub">Files and text pre-fill the chat</span>
              </div>
            </div>
          )}
          {showWelcome && (
            <WelcomeOverlay
              shortcut={payload?.shortcut ?? "CmdOrCtrl+Shift+A"}
              gallery={welcomeGallery}
              onAddAgent={(a) => {
                setWelcomeGallery((g) =>
                  g.map((x) => (x.id === a.id ? { ...x, configured: true } : x))
                );
                void configureAgent(a.id, null).catch(() =>
                  setWelcomeGallery((g) =>
                    g.map((x) => (x.id === a.id ? { ...x, configured: false } : x))
                  )
                );
              }}
              onDismiss={dismissWelcome}
            />
          )}
          {showShortcuts && (
            <ShortcutSheet
              shortcut={payload?.shortcut ?? "CmdOrCtrl+Shift+A"}
              onClose={closeShortcuts}
            />
          )}

          {/* Unified Tahoe top bar */}
          <header className="palette-header" onDoubleClick={hide} data-tauri-drag-region>
            {(step === "home" || step === "loading") && (
              <>
                <span className="logo" data-tauri-drag-region>
                  <HandoverMark size={16} />
                </span>
                <input
                  ref={filterInputRef}
                  type="text"
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={step === "home" && pickerItems.length > 0}
                  aria-controls="agent-picker-list"
                  aria-activedescendant={
                    step === "home" && pickerItems[highlight]
                      ? `agent-option-${pickerItems[highlight].agent.meta.id}`
                      : undefined
                  }
                  className="palette-filter"
                  data-testid="agent-filter"
                  aria-label="Filter agents"
                  placeholder="Choose an agent or type to filter…"
                  spellCheck={false}
                  autoComplete="off"
                  value={filterQuery}
                  onChange={(e) => {
                    setFilterQuery(e.target.value);
                    setHighlightId(null);
                  }}
                />
                {filterQuery && (
                  <button
                    type="button"
                    className="icon-btn filter-clear"
                    aria-label="Clear filter"
                    onClick={() => {
                      setFilterQuery("");
                      setHighlightId(null);
                      filterInputRef.current?.focus();
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </>
            )}

            {step === "chat" && chatAgent && (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="All agents"
                  title="All agents (Esc)"
                  onClick={goHome}
                >
                  <Icon name="back" size={15} />
                </button>
                <div className="chat-switcher" ref={chatSwitcherRef}>
                  <button
                    type="button"
                    className="chat-agent-switcher"
                    data-testid="chat-agent-switcher"
                    aria-haspopup="menu"
                    aria-expanded={chatMenuOpen}
                    aria-label={`Agent: ${chatAgent.name}${chatIsRunning ? " (running)" : " (idle)"}`}
                    onClick={() => setChatMenuOpen((v) => !v)}
                  >
                    <span className="chat-switcher-logo">
                      <AgentLogo id={chatAgent.id} size={16} />
                    </span>
                    <span className="chat-switcher-name">{chatAgent.name}</span>
                    <span
                      className={`status-dot ${chatIsRunning ? "ok" : "idle"}`}
                      aria-hidden="true"
                    />
                    <Icon name="chevronsUpDown" size={11} className="chat-switcher-chev" />
                  </button>
                  {chatMenuOpen && (
                    <div
                      className="chat-switcher-menu"
                      role="menu"
                      aria-label="Switch agent"
                    >
                      {allItems.map((it) => {
                        const available = it.agent.status.available;
                        const active = it.agent.meta.id === chatAgent.id;
                        const running = isAgentRunning(it);
                        return (
                          <button
                            key={it.agent.meta.id}
                            type="button"
                            role="menuitem"
                            disabled={!available}
                            className={`chat-switcher-item${active ? " active" : ""}`}
                            onClick={() => chooseAgent(it)}
                          >
                            <span className="chat-switcher-logo">
                              <AgentLogo id={it.agent.meta.id} size={15} />
                            </span>
                            <span className="chat-switcher-item-name">
                              {it.agent.meta.name}
                            </span>
                            <span
                              className={`status-dot ${
                                !available ? "off" : running ? "ok" : "idle"
                              }`}
                              aria-hidden="true"
                            />
                            {active && <Icon name="check" size={12} />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}

            {(step === "history" || step === "done" || step === "error") && (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Back"
                  title="Back"
                  onClick={() => {
                    if (step === "done" && fromHistory) setStep("history");
                    else goHome();
                  }}
                >
                  <Icon name="back" size={15} />
                </button>
                <span className="header-view-title" data-tauri-drag-region>
                  {step === "history"
                    ? "Recent handoffs"
                    : step === "done" && outcome
                      ? outcomeTitle(outcome)
                      : "Error"}
                </span>
              </>
            )}

            <div className="header-tools">
              <button
                type="button"
                className={`tool-btn${step === "history" || step === "done" ? " active" : ""}`}
                title="Recent handoffs"
                aria-label="Recent handoffs"
                onClick={step === "history" ? goHome : goHistory}
              >
                <Icon name="history" size={14} />
              </button>
              <button
                type="button"
                className="tool-btn"
                title="Keyboard shortcuts (?)"
                aria-label="Keyboard shortcuts"
                onClick={openShortcuts}
              >
                <Icon name="keyboard" size={14} />
              </button>
              <button
                type="button"
                className="tool-btn"
                title="Settings (⌘,)"
                aria-label="Open settings"
                onClick={openSettings}
              >
                <Icon name="settings" size={14} />
              </button>
            </div>
          </header>

          <div className="palette-body">
            {dropError && (
              <div className="drop-error" role="alert" data-testid="drop-error">
                <Icon name="warning" size={12} />
                <span>{dropError}</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Dismiss"
                  onClick={() => setDropError("")}
                >
                  <Icon name="close" size={11} />
                </button>
              </div>
            )}

            {step === "loading" && (
              <div className="status-body">
                <div className="spinner" />
                <p>Loading…</p>
              </div>
            )}

            {step === "home" && payload && (
              <div key={`home-${generationRef.current}`} className="step-in home-pane">
                {draft && (
                  <div className="captured-line" data-testid="captured-line">
                    <Icon name="clipboard" size={12} />
                    <span className="captured-text">
                      Will start the chat with: {truncate(draft, 80)}
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Clear captured context"
                      onClick={() => {
                        setDraft("");
                        setDraftSignal((n) => n + 1);
                      }}
                    >
                      <Icon name="close" size={11} />
                    </button>
                  </div>
                )}

                {payload.agents.length === 0 ? (
                  <div className="empty-state" data-testid="empty-state">
                    <span className="status-icon warn" aria-hidden="true">
                      <Icon name="agentLocal" size={20} />
                    </span>
                    <h2>No agents are available yet.</h2>
                    <p>
                      Running agents (Claude Code, Hermes, Codex, …) appear here
                      automatically.
                    </p>
                    <div className="status-actions">
                      <button type="button" className="btn primary" onClick={openSettings}>
                        <Icon name="settings" size={13} />
                        Open Settings to add an agent
                      </button>
                    </div>
                  </div>
                ) : (
                  <AgentPicker
                    groups={pickerGroups}
                    filterQuery={filterQuery}
                    highlight={highlight}
                    onHighlight={setHighlight}
                    onChoose={chooseAgent}
                    onClearFilter={() => {
                      setFilterQuery("");
                      setHighlightId(null);
                      filterInputRef.current?.focus();
                    }}
                    onOpenSettings={openSettings}
                  />
                )}
              </div>
            )}

            {step === "chat" && chatAgent && (
              <ChatView
                agent={chatAgent}
                sessionId={chatThread?.sessionId ?? null}
                session={chatLiveSession}
                turns={chatThread?.turns ?? []}
                sendingText={pendingSend?.text ?? null}
                elapsed={elapsed}
                activity={activity}
                draft={draft}
                draftSignal={draftSignal}
                onApprove={
                  chatLiveSession?.blocked
                    ? (approve) => void handleApprove(chatAgent, chatLiveSession, approve)
                    : undefined
                }
                approving={approvingAgent === chatAgent.id}
                approvalNote={
                  approvalNote?.agentId === chatAgent.id ? approvalNote.result : null
                }
                onSend={(t) => void sendChatMessage(t)}
                liveReply={cleanReply(pendingSend?.reply ?? "")}
                stopping={pendingSend?.stopping ?? false}
                onStop={stopChat}
              />
            )}

            {step === "done" && outcome && (
              <ResultPanel
                outcome={outcome}
                fromHistory={fromHistory}
                onBack={() => setStep("history")}
                onCopyReply={copyReply}
                onCopyPrompt={copyPrompt}
                onChat={enterChat}
                onRepeatWithAnotherAgent={() =>
                  outcome && resendWithAnotherFromHistory(outcome)
                }
                onClose={hide}
              />
            )}

            {step === "history" && (
              <div key="history" className="step-in" style={{ display: "contents" }}>
                <HistoryList
                  history={history}
                  onOpen={openHistoryEntry}
                  onRetry={retryFromHistory}
                  onCopyResult={(o) =>
                    copyText_(cleanReply(o.receipt?.stdout ?? "") || (o.error ?? ""))
                  }
                  onResendWithAnother={resendWithAnotherFromHistory}
                  onClear={() => void clearAllHistory()}
                />
              </div>
            )}

            {step === "error" && (
              <ErrorState
                message={errorText}
                canRetry={false}
                onRetry={() => undefined}
                onCopyPrompt={copyPrompt}
                onClose={hide}
              />
            )}
          </div>

          <footer className="palette-footer">
            <span className="footer-hint">
              {step === "history" ? (
                <>
                  <span className="hint-item">
                    <kbd>↵</kbd> Open
                  </span>
                  <span className="hint-item">
                    <kbd>esc</kbd> Close
                  </span>
                </>
              ) : step === "chat" ? (
                <>
                  <span className="hint-item">
                    <kbd>↵</kbd> Send
                  </span>
                  <span className="hint-item">
                    <kbd>⇧↵</kbd> Newline
                  </span>
                  <span className="hint-item">
                    <kbd>esc</kbd> Agents
                  </span>
                </>
              ) : step === "home" ? (
                <>
                  <span className="hint-item">
                    <kbd>↑↓</kbd> Select
                  </span>
                  <span className="hint-item">
                    <kbd>↵</kbd> Chat
                  </span>
                  <span className="hint-item">
                    <kbd>esc</kbd> {filterQuery ? "Clear" : "Close"}
                  </span>
                </>
              ) : (
                <span className="hint-item">
                  <kbd>esc</kbd> Close
                </span>
              )}
            </span>
          </footer>
        </div>
      </div>
    </div>
  );
}
