import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { HandoverMark, Icon } from "./Icons";
import AgentList from "./components/AgentList";
import ChatView from "./components/ChatView";
import Composer from "./components/Composer";
import ErrorState from "./components/ErrorState";
import HistoryList from "./components/HistoryList";
import ResultPanel from "./components/ResultPanel";
import WelcomeOverlay from "./components/WelcomeOverlay";
import {
  byteLength,
  captureSnippet,
  cleanReply,
  failureMessage,
  fmtDuration,
  formatShortcut,
  replySnippet,
  truncate,
} from "./lib/format";
import {
  agentRow,
  canReceive,
  composeMessage,
  EMPTY_DRAFT,
  hasContent,
  matchRows,
  mentionQuery,
  mergeDrafts,
  sortRows,
  withoutMention,
  type AgentRow,
} from "./lib/home";
import { isComposing } from "./lib/keys";
import {
  approveSession,
  clearHistory,
  configureAgent,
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
  AgentMeta,
  ApprovalResult,
  Capture,
  ChatThread,
  ChatTurn,
  Draft,
  GalleryAgent,
  HandoffActivity,
  HandoffPhase,
  LiveSession,
  PalettePayload,
  PaletteStep,
  PendingSend,
  SendOutcome,
  SettingsTab,
} from "./lib/types";
import { WELCOME_STORAGE_KEY } from "./lib/types";
import { usePaletteSize } from "./lib/usePaletteSize";

/** Messages are delivered verbatim through this action. */
const ASK_ACTION = "ask";

/** How often the palette re-reads agent status from the daemon. */
export const STATUS_POLL_MS = 4000;

/** Hidden for this long with nothing running, the palette opens on the list. */
const FORGET_VIEW_MS = 10 * 60_000;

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

type Threads = Record<string, ChatThread>;

function rowsFor(payload: PalettePayload, threads: Threads): AgentRow[] {
  const sessions = new Map<string, LiveSession>();
  // Freshest first, so the first one per agent wins.
  for (const s of payload.sessions ?? []) {
    if (!sessions.has(s.agent_id)) sessions.set(s.agent_id, s);
  }
  return payload.agents.map((a) =>
    agentRow(a, sessions.get(a.meta.id) ?? null, threads[a.meta.id])
  );
}

/** The next installed row in a direction, wrapping round. */
function nextRow(rows: AgentRow[], from: number, delta: 1 | -1): number {
  for (let n = 1; n <= rows.length; n++) {
    const i = (from + delta * n + rows.length * n) % rows.length;
    if (rows[i].status !== "missing") return i;
  }
  return from;
}

function welcomeSeen(): boolean {
  try {
    return !!localStorage.getItem(WELCOME_STORAGE_KEY);
  } catch {
    return true;
  }
}

export default function App() {
  const [step, setStepState] = useState<PaletteStep>("loading");
  const stepRef = useRef<PaletteStep>(step);
  const setStep = useCallback((s: PaletteStep) => {
    stepRef.current = s;
    setStepState(s);
  }, []);

  const [payload, setPayloadState] = useState<PalettePayload | null>(null);
  const payloadRef = useRef<PalettePayload | null>(null);
  const setPayload = useCallback((p: PalettePayload) => {
    payloadRef.current = p;
    setPayloadState(p);
  }, []);

  const [history, setHistory] = useState<SendOutcome[]>([]);
  const [outcome, setOutcome] = useState<SendOutcome | null>(null);
  const [errorText, setErrorText] = useState("");
  const [now, setNow] = useState(() => Date.now());

  /** Conversations by agent id, kept until Handover quits. */
  const [threads, setThreads] = useState<Threads>({});
  const threadsRef = useRef(threads);
  const threadKeyRef = useRef(0);
  /** The agent whose conversation is open in the chat view. */
  const [chatAgentId, setChatAgentId] = useState<string | null>(null);
  const chatAgentIdRef = useRef<string | null>(null);

  /** The message on the list, not yet given to an agent. */
  const [homeDraft, setHomeDraftState] = useState<Draft>(EMPTY_DRAFT);
  const homeDraftRef = useRef(homeDraft);
  const setHomeDraft = useCallback((d: Draft) => {
    homeDraftRef.current = d;
    setHomeDraftState(d);
  }, []);
  /** Selected agent by id, so a changing list never moves the selection. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** Agent order, fixed while the list is on screen. */
  const [order, setOrder] = useState<string[]>([]);
  /** Recently used agent ids, most recent first. */
  const recentRef = useRef<string[]>([]);

  const [showWelcome, setShowWelcome] = useState(false);
  const showWelcomeRef = useRef(false);
  const [gallery, setGallery] = useState<GalleryAgent[]>([]);

  const [dragActive, setDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  const [dropError, setDropError] = useState("");

  const [approvingAgent, setApprovingAgent] = useState<string | null>(null);
  const [approvalNote, setApprovalNote] = useState<{
    agentId: string;
    result: ApprovalResult;
  } | null>(null);

  /** The text box on screen: the message on the list, or the reply in a chat. */
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const hiddenAtRef = useRef<number | null>(null);

  const focusInput = useCallback(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  // Mirrored in a ref: replies and streamed output land outside React's
  // render cycle and must see the current conversations.
  const updateThreads = useCallback((fn: (t: Threads) => Threads) => {
    threadsRef.current = fn(threadsRef.current);
    setThreads(threadsRef.current);
  }, []);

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

  const openSettings = useCallback((tab?: SettingsTab | "shortcuts") => {
    void openSettingsWindow(tab).catch(() => undefined);
  }, []);

  const hide = useCallback(() => {
    hiddenAtRef.current = Date.now();
    void hidePalette();
  }, []);

  // -------------------------------------------------------------------------
  // Navigation
  // -------------------------------------------------------------------------

  const showHome = useCallback(() => {
    const p = payloadRef.current;
    if (p) {
      const rows = sortRows(
        rowsFor(p, threadsRef.current),
        recentRef.current,
        p.default_agent_id
      );
      setOrder(rows.map((r) => r.agent.meta.id));
    }
    // With a message waiting, Enter must still go to the agent chosen for it.
    if (!hasContent(homeDraftRef.current)) setSelectedId(null);
    chatAgentIdRef.current = null;
    setChatAgentId(null);
    setStep("home");
    focusInput();
  }, [focusInput, setStep]);

  /** Opens an agent's conversation. `from` starts it from an earlier result. */
  const openChat = useCallback(
    (agent: AgentMeta, from?: { turns: ChatTurn[]; sessionId: string | null }) => {
      updateThreads((all) => {
        const kept = all[agent.id];
        const reuse =
          kept && (!from || kept.pending || (kept.sessionId && kept.sessionId === from.sessionId));
        const thread: ChatThread = reuse
          ? { ...kept, unread: false }
          : {
              key: ++threadKeyRef.current,
              agent,
              turns: from?.turns ?? [],
              sessionId: from?.sessionId ?? null,
              sessionExplicit: !!from,
              pending: null,
              unread: false,
              draft: kept?.draft ?? EMPTY_DRAFT,
            };
        return { ...all, [agent.id]: thread };
      });
      chatAgentIdRef.current = agent.id;
      setChatAgentId(agent.id);
      setStep("chat");
      focusInput();
    },
    [focusInput, setStep, updateThreads]
  );

  const setChatDraft = useCallback(
    (fn: (d: Draft) => Draft) => {
      const thread = threadsRef.current[chatAgentIdRef.current ?? ""];
      if (thread) patchThread(thread.key, (t) => ({ ...t, draft: fn(t.draft) }));
    },
    [patchThread]
  );

  const openHistory = useCallback(
    async (handoffId?: string) => {
      try {
        const h = await getRecentHandoffs();
        setHistory(h);
        const entry = handoffId ? h.find((o) => o.id === handoffId) : undefined;
        setOutcome(entry ?? null);
        setStep(entry ? "done" : "history");
      } catch (e) {
        setErrorText(String(e));
        setStep("error");
      }
    },
    [setStep]
  );

  /** Reads fresh status and shows the palette where it was left. */
  const refresh = useCallback(async () => {
    const hiddenFor = hiddenAtRef.current === null ? 0 : Date.now() - hiddenAtRef.current;
    hiddenAtRef.current = null;
    setDropError("");
    try {
      const [p, h] = await Promise.all([getPalettePayload(), getRecentHandoffs()]);
      setPayload(p);
      setHistory(h);
      recentRef.current = [...new Set([...recentRef.current, ...h.map((o) => o.agent_id)])];
      const busy = Object.values(threadsRef.current).some((t) => t.pending);
      const at = stepRef.current;
      if (
        ["home", "loading", "error"].includes(at) ||
        (!busy && hiddenFor >= FORGET_VIEW_MS)
      ) {
        showHome();
        return;
      }
      const open = at === "chat" ? threadsRef.current[chatAgentIdRef.current ?? ""] : undefined;
      if (open) patchThread(open.key, (t) => ({ ...t, unread: false }));
      focusInput();
    } catch (e) {
      setErrorText(String(e));
      setStep("error");
    }
  }, [focusInput, patchThread, setPayload, setStep, showHome]);

  const setWelcome = useCallback((v: boolean) => {
    showWelcomeRef.current = v;
    setShowWelcome(v);
  }, []);

  const dismissWelcome = useCallback(() => {
    setWelcome(false);
    void refresh();
  }, [refresh, setWelcome]);

  const onPaletteOpen = useCallback(() => {
    if (showWelcomeRef.current) {
      dismissWelcome();
    } else if (!welcomeSeen()) {
      try {
        localStorage.setItem(WELCOME_STORAGE_KEY, "1");
      } catch {
        /* storage unavailable */
      }
      setWelcome(true);
      getAvailableAgents()
        .then(setGallery)
        .catch(() => setGallery([]));
    } else {
      void refresh();
    }
  }, [dismissWelcome, refresh, setWelcome]);

  // -------------------------------------------------------------------------
  // Dropped files and text
  // -------------------------------------------------------------------------

  /** Adds to the message on screen: the open chat's, otherwise the list's. */
  const addToDraft = useCallback(
    (extra: Draft) => {
      if (stepRef.current === "chat") {
        setChatDraft((d) => mergeDrafts(d, extra));
        focusInput();
      } else {
        setHomeDraft(mergeDrafts(homeDraftRef.current, extra));
        if (stepRef.current === "home") focusInput();
        else showHome();
      }
    },
    [focusInput, setChatDraft, setHomeDraft, showHome]
  );

  const dropFiles = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return;
      try {
        const files = await readDroppedFiles(paths);
        const readable = files.filter((f) => f.kind === "text" || f.kind === "image");
        const refused = files.filter((f) => !readable.includes(f));
        setDropError(refused.map((f) => `${f.name}: ${f.note ?? "not readable"}`).join("\n"));
        if (readable.length) addToDraft({ text: "", files: readable });
      } catch (e) {
        setDropError(String(e));
      }
    },
    [addToDraft]
  );

  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (e.type === "dragenter") dragDepthRef.current += 1;
    setDragActive(true);
  };
  const onDragLeave = (e: DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const text = (e.dataTransfer?.getData("text/plain") ?? "").trim();
    if (text) addToDraft({ text, files: [] });
  };

  // -------------------------------------------------------------------------
  // Events from the app shell and the daemon
  // -------------------------------------------------------------------------

  useEffect(() => {
    const unlisteners: (() => void)[] = [];
    const on = <T,>(event: string, fn: (payload: T) => void) => {
      void listen<T>(event, (e) => fn(e.payload)).then((off) => unlisteners.push(off));
    };
    on("palette:open", onPaletteOpen);
    on("palette:hidden", () => {
      hiddenAtRef.current = Date.now();
    });
    on("palette:history", () => void openHistory());
    on<string>("palette:handoff", (id) => void openHistory(id));
    on<{ id: string; stream: string; chunk: string }>(
      "handoff:output",
      ({ id, stream, chunk }) => {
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
      }
    );
    on<{ id: string; agent_id?: string | null; prompt_len: number }>(
      "handoff:started",
      ({ id, agent_id, prompt_len }) => {
        const agentId = agent_id ?? chatAgentIdRef.current;
        // Stop was pressed before there was an id to stop.
        const pending = agentId ? threadsRef.current[agentId]?.pending : null;
        if (pending?.stopping && pending.handoffId === null) void stopHandoff(id);
        patchPending(
          (t) => t.agent.id === agentId && t.pending?.handoffId === null,
          (p) => ({ ...p, handoffId: id, promptBytes: prompt_len })
        );
      }
    );
    on("tauri://drag-enter", () => setDragActive(true));
    on("tauri://drag-leave", () => setDragActive(false));
    on<{ paths: string[] }>("tauri://drag-drop", ({ paths }) => {
      dragDepthRef.current = 0;
      setDragActive(false);
      void dropFiles(paths ?? []);
    });
    return () => unlisteners.forEach((off) => off());
  }, [dropFiles, onPaletteOpen, openHistory, patchPending]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Labels follow the agents while the list or a chat is open.
  useEffect(() => {
    if (step !== "home" && step !== "chat") return;
    const ms =
      (window as unknown as { __handoverStatusPollMs?: number }).__handoverStatusPollMs ??
      STATUS_POLL_MS;
    const id = window.setInterval(() => {
      void getPalettePayload()
        .then(setPayload)
        .catch(() => undefined);
    }, ms);
    return () => window.clearInterval(id);
  }, [setPayload, step]);

  // -------------------------------------------------------------------------
  // The list
  // -------------------------------------------------------------------------

  const allRows = useMemo(() => {
    if (!payload) return [];
    const rows = rowsFor(payload, threads);
    const place = (r: AgentRow) => {
      const i = order.indexOf(r.agent.meta.id);
      return i < 0 ? order.length : i;
    };
    return rows.sort((a, b) => place(a) - place(b));
  }, [order, payload, threads]);

  const query = mentionQuery(homeDraft.text);
  const { rows, mentioned } = useMemo(() => {
    const matches = query === null ? [] : matchRows(allRows, query);
    return matches.length ? { rows: matches, mentioned: true } : { rows: allRows, mentioned: false };
  }, [allRows, query]);

  const selected = useMemo(() => {
    const usable = (r: AgentRow) => r.status !== "missing";
    const i = rows.findIndex((r) => r.agent.meta.id === selectedId && usable(r));
    return i >= 0 ? i : Math.max(0, rows.findIndex(usable));
  }, [rows, selectedId]);
  const target = rows[selected]?.status === "missing" ? undefined : rows[selected];

  // Pin the selection to an agent as soon as there is one, so a change in the
  // list can't slide a different agent under Enter.
  const targetId = target?.agent.meta.id ?? null;
  useEffect(() => {
    if (targetId && targetId !== selectedId && !mentioned) setSelectedId(targetId);
  }, [mentioned, selectedId, targetId]);

  /** What would be handed over: the message without the "@name" being typed. */
  const outgoing: Draft = mentioned
    ? { ...homeDraft, text: withoutMention(homeDraft.text) }
    : homeDraft;

  // -------------------------------------------------------------------------
  // Sending
  // -------------------------------------------------------------------------

  const notify = useCallback((title: string, body: string) => {
    void notifyResult(title, body).catch(() => undefined);
  }, []);

  const send = useCallback(
    async (agentId: string, text: string) => {
      const thread = threadsRef.current[agentId];
      if (!text || !thread || thread.pending) return;
      const { key, agent } = thread;
      const capture: Capture = {
        id: "",
        timestamp: new Date().toISOString(),
        source: { type: "manual", application: "handover" },
        content: { type: "text", text },
        metadata: { chat: "true" },
      };
      patchThread(key, (t) => ({
        ...t,
        pending: {
          text,
          startedAt: Date.now(),
          handoffId: null,
          promptBytes: null,
          firstChunkAt: null,
          lastChunkAt: null,
          live: "",
          reply: "",
          stopping: false,
        },
      }));
      recentRef.current = [agent.id, ...recentRef.current.filter((x) => x !== agent.id)];
      await new Promise<void>((r) => requestAnimationFrame(() => r()));

      let res: SendOutcome;
      try {
        res = await sendHandoff(
          ASK_ACTION,
          agent.id,
          capture,
          thread.sessionExplicit ? thread.sessionId : null
        );
      } catch (e) {
        res = {
          id: `chat-${Date.now()}`,
          ok: false,
          agent_id: agent.id,
          agent_name: agent.name,
          action_id: ASK_ACTION,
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
    [notify, patchThread]
  );

  /** Enter, a click or ⌘1–9 on a row: hands the message over, or opens the chat. */
  const choose = (row: AgentRow) => {
    if (row.status === "missing") return;
    const { meta } = row.agent;
    openChat(meta);
    setSelectedId(meta.id);
    if (!hasContent(outgoing)) {
      if (mentioned) setHomeDraft(EMPTY_DRAFT);
      return;
    }
    setHomeDraft(EMPTY_DRAFT);
    if (canReceive(row)) void send(meta.id, composeMessage(outgoing));
    else setChatDraft((d) => mergeDrafts(d, outgoing));
  };

  const thread = chatAgentId === null ? undefined : threads[chatAgentId];
  const pending = thread?.pending ?? null;

  const sendReply = () => {
    if (!thread || thread.pending || !hasContent(thread.draft)) return;
    const text = composeMessage(thread.draft);
    setChatDraft(() => EMPTY_DRAFT);
    void send(thread.agent.id, text);
  };

  const stopChat = () => {
    if (!pending || pending.stopping) return;
    patchPending(
      (t) => t.key === thread?.key,
      (p) => ({ ...p, stopping: true })
    );
    if (pending.handoffId) void stopHandoff(pending.handoffId);
  };

  const approve = async (agentId: string, session: LiveSession, yes: boolean) => {
    setApprovingAgent(agentId);
    setApprovalNote(null);
    try {
      const result = await approveSession(agentId, session.session_id, yes);
      setApprovalNote({ agentId, result });
    } catch (e) {
      setApprovalNote({ agentId, result: { verified: false, message: String(e) } });
    } finally {
      setApprovingAgent(null);
    }
  };

  // Ticks the elapsed timer and phase while a visible handoff is running.
  const waiting = step === "chat" && pending !== null;
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [waiting, pending?.startedAt]);

  // -------------------------------------------------------------------------
  // Results
  // -------------------------------------------------------------------------

  const resultAgent = (o: SendOutcome): AgentMeta =>
    payload?.agents.find((a) => a.meta.id === o.agent_id)?.meta ?? {
      id: o.agent_id,
      name: o.agent_name,
      description: "",
      kind: "command",
    };
  const chatFrom = (o: SendOutcome) =>
    openChat(resultAgent(o), {
      turns: [{ prompt: o.prompt, outcome: o }],
      sessionId: o.session_id ?? null,
    });
  const askedText = (o: SendOutcome): Draft => ({
    text: captureSnippet(o.capture ?? null),
    files: [],
  });

  // -------------------------------------------------------------------------
  // Keyboard
  // -------------------------------------------------------------------------

  const onHomeKey = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement | null;
    if (el?.tagName === "BUTTON" && e.key === "Enter") return;
    const box = el instanceof HTMLTextAreaElement ? el : null;
    const plain = !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (target) choose(target);
    } else if (e.key === "?" && !hasContent(homeDraftRef.current)) {
      e.preventDefault();
      openSettings("shortcuts");
    } else if (plain && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      const down = e.key === "ArrowDown";
      // Inside a longer message the arrows move the caret first.
      const beyond = box
        ? down
          ? box.value.slice(box.selectionEnd)
          : box.value.slice(0, box.selectionStart)
        : "";
      if (beyond.includes("\n") || !target) return;
      e.preventDefault();
      setSelectedId(rows[nextRow(rows, selected, down ? 1 : -1)].agent.meta.id);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isComposing(e)) return;
    const command = e.metaKey || e.ctrlKey;
    if (command && e.key === ",") {
      e.preventDefault();
      openSettings();
    } else if (showWelcome) {
      if (e.key === "Escape") hide();
    } else if (command && e.key.toLowerCase() === "y") {
      e.preventDefault();
      if (step === "history") showHome();
      else void openHistory();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (step === "done") setStep("history");
      else if (step === "chat" || step === "history") showHome();
      else hide();
    } else if (step === "home" && command && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      const row = rows[Number(e.key) - 1];
      if (row) choose(row);
    } else if (step === "home") {
      onHomeKey(e);
    } else if (step === "chat" && e.key === "Enter" && !e.shiftKey && e.target === inputRef.current) {
      e.preventDefault();
      sendReply();
    }
  };
  const onKeyDownRef = useRef(onKeyDown);
  useEffect(() => {
    onKeyDownRef.current = onKeyDown;
  });
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKeyDownRef.current(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  const activity: HandoffActivity | null = pending && {
    phase: sendPhase(pending, now),
    promptBytes: pending.promptBytes,
    firstResponseMs: firstResponseMs(pending),
    outputBytes: byteLength(pending.live),
    output: pending.live,
  };

  const paletteRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const sizeMode = (step === "home" || step === "loading") && !showWelcome ? "home" : "panel";
  usePaletteSize(paletteRef, cardRef, sizeMode);

  const shortcut = payload?.shortcut ?? "CmdOrCtrl+Shift+A";
  const chatRow = allRows.find((r) => r.agent.meta.id === chatAgentId);

  const hints: [string, string][] =
    step === "home"
      ? target
        ? [
            [
              "↵",
              `${hasContent(outgoing) && canReceive(target) ? "Send to" : "Open"} ${target.agent.meta.name}`,
            ],
            ["↑↓", "Choose"],
            ["@", "Find agent"],
          ]
        : [["esc", "Hide"]]
      : step === "chat"
        ? pending
          ? [["esc", "Agents"], [formatShortcut(shortcut), "Hide, keep working"]]
          : [["↵", "Send"], ["⇧↵", "New line"], ["esc", "Agents"]]
        : step === "history" && history.length > 0
          ? [["↵", "Open"], ["↑↓", "Choose"], ["esc", "Agents"]]
          : step === "done"
            ? [["esc", "History"]]
            : [["esc", step === "history" ? "Agents" : "Hide"]];

  const footer = (extra?: ReactNode) => (
    <footer className="foot" data-testid="footer">
      <span className="hints">
        {hints.map(([k, label]) => (
          <span key={k}>
            <kbd>{k}</kbd>
            {label}
          </span>
        ))}
      </span>
      {extra}
    </footer>
  );

  return (
    <div
      ref={paletteRef}
      className={`palette ${sizeMode}`}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="palette-card" ref={cardRef}>
        {showWelcome ? (
          <WelcomeOverlay
            shortcut={shortcut}
            ready={(payload?.agents ?? []).filter((a) => a.status.available).map((a) => a.meta)}
            gallery={gallery}
            onAddAgent={(a) => {
              const mark = (configured: boolean) =>
                setGallery((g) => g.map((x) => (x.id === a.id ? { ...x, configured } : x)));
              mark(true);
              void configureAgent(a.id, null).catch(() => mark(false));
            }}
            onOpenSettings={() => openSettings("agents")}
            onDismiss={dismissWelcome}
          />
        ) : (
          <>
            {dropError && (
              <div className="drop-error" role="alert" data-testid="drop-error">
                <span>{dropError}</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Dismiss"
                  onClick={() => setDropError("")}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            )}

            {(step === "home" || step === "loading") && (
              <>
                <header className="home-head" data-tauri-drag-region>
                  <HandoverMark size={20} />
                  <Composer
                    inputRef={inputRef}
                    draft={homeDraft}
                    onDraft={(d) => {
                      setHomeDraft(d);
                      // Typing a name picks its first match.
                      if (mentionQuery(d.text) && mentionQuery(d.text) !== query) setSelectedId(null);
                    }}
                    role="combobox"
                    aria-label="Message"
                    aria-autocomplete="list"
                    aria-expanded={rows.length > 0}
                    aria-controls="agent-list"
                    aria-activedescendant={targetId ? `agent-option-${targetId}` : undefined}
                    placeholder="Write or drop something to hand over"
                  />
                </header>
                {payload && payload.agents.length === 0 ? (
                  <div className="status-body" data-testid="empty-state">
                    <h2>No agents yet</h2>
                    <p>Add one that is installed on this computer, such as Codex or Claude Code.</p>
                    <div className="status-actions">
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => openSettings("agents")}
                      >
                        Add an agent
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="view-body">
                    <AgentList
                      rows={rows}
                      selected={selected}
                      onSelect={(i) => setSelectedId(rows[i].agent.meta.id)}
                      onChoose={choose}
                    />
                  </div>
                )}
                {footer(
                  <span className="foot-tools">
                    <button type="button" className="link-btn" onClick={() => void openHistory()}>
                      History
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Settings"
                      title="Settings (⌘,)"
                      onClick={() => openSettings()}
                    >
                      <Icon name="settings" size={16} />
                    </button>
                  </span>
                )}
              </>
            )}

            {step === "chat" && thread && (
              <>
                <ChatView
                  thread={thread}
                  row={chatRow}
                  elapsed={pending ? Math.max(0, Math.floor((now - pending.startedAt) / 1000)) : 0}
                  activity={activity}
                  liveReply={cleanReply(pending?.reply ?? "")}
                  inputRef={inputRef}
                  approving={approvingAgent === thread.agent.id}
                  approvalNote={approvalNote?.agentId === thread.agent.id ? approvalNote.result : null}
                  onApprove={(yes) => {
                    if (chatRow?.session) void approve(thread.agent.id, chatRow.session, yes);
                  }}
                  onDraft={(d) => setChatDraft(() => d)}
                  onAskAgain={(text) => void send(thread.agent.id, text)}
                  onStop={stopChat}
                  onBack={showHome}
                />
                {footer()}
              </>
            )}

            {step === "history" && (
              <>
                <HistoryList
                  history={history}
                  onOpen={(o) => {
                    setOutcome(o);
                    setStep("done");
                  }}
                  onBack={showHome}
                />
                {footer(
                  history.length > 0 && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => {
                        clearHistory()
                          .then(() => setHistory([]))
                          .catch((e) => {
                            setErrorText(String(e));
                            setStep("error");
                          });
                      }}
                    >
                      Clear history
                    </button>
                  )
                )}
              </>
            )}

            {step === "done" && outcome && (
              <>
                <ResultPanel
                  outcome={outcome}
                  onBack={() => setStep("history")}
                  onChat={() => chatFrom(outcome)}
                  onAskAgain={() => {
                    chatFrom(outcome);
                    setChatDraft((d) => mergeDrafts(d, askedText(outcome)));
                  }}
                  onAnotherAgent={() => {
                    setHomeDraft(mergeDrafts(homeDraftRef.current, askedText(outcome)));
                    showHome();
                  }}
                />
                {footer()}
              </>
            )}

            {step === "error" && (
              <ErrorState message={errorText} onRetry={() => void refresh()} onClose={hide} />
            )}
          </>
        )}
        {dragActive && (
          <div className="drop-overlay" data-testid="drop-overlay">
            Drop to add it to your message
          </div>
        )}
      </div>
    </div>
  );
}
