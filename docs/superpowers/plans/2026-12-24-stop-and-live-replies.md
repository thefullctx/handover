# Stop and Live Replies Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user stop a running request, see Claude Code's reply as it is written, and give agents 30 minutes instead of 5.

**Architecture:** A cancel flag travels with each `AgentRequest`; `run_command` checks it in its existing wait loop. The daemon keeps running handoffs by id so the desktop app can stop one. Claude's stream-json is turned into plain text inside the pipe reader, before the size cap, so everything downstream still sees plain text.

**Tech Stack:** Rust (core, agents, daemon crates; Tauri 2), React 18, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-24-palette-redesign-design.md` (Chat, Delivery part 1)

## Global Constraints

- Stop: SIGTERM to the process group, SIGKILL after 2 seconds.
- Received text stays, followed by "Stopped". History shows stopped, not failed. No notification.
- Never simulate typing. Agents that answer in one piece keep the working animation.
- Built-in time limit 1800 seconds; limits in a user's config are not changed.
- A user's configured command is never rewritten on disk.
- Every behaviour gets a failing test first.

## Review Focus

1. Agent ignores SIGTERM: still gone within about 2 seconds (Task 1).
2. A grandchild keeps the output pipe open after the shell exits: Stop still returns (Task 1).
3. Stop pressed before the handoff id is known: it is stopped once the id arrives (Task 4).
4. A JSON line split across reads, or inside a multi-byte character: text is intact (Task 2).
5. A subagent's text must not leak into the reply; non-JSON lines must not vanish (Task 2).

---

### Task 1: Stop a running command

**Files:** `crates/core/src/agent.rs`, `crates/agents/src/{generic_command,session_agent}.rs`

**Interfaces (produces):**
- `handover_core::agent::CancelToken` (`Clone + Default + Debug`): `cancel(&self)`, `is_cancelled(&self) -> bool`
- `AgentRequest.cancel: CancelToken`; `SendReceipt.stopped: bool` (serde default false)
- `run_command(config, command, request: &AgentRequest, session, stream)`

- [x] Tests in `generic_command.rs`: `stop_ends_the_command_and_keeps_its_output` (`printf partial; sleep 30`; returns in under 2 s, `stopped`, `!ok`, stdout `partial`, detail `Stopped`); `stop_forces_a_command_that_ignores_the_polite_signal` (`trap '' TERM`; returns in 2 to 4 s); `stop_ends_background_children_holding_the_pipe`; `a_request_stopped_before_it_starts_never_runs`.
- [x] Test in `session_agent.rs`: `a_stopped_resume_does_not_start_a_fresh_session`.
- [x] See them fail, implement, see them pass, commit.

### Task 2: Live text from Claude Code

**Files:** create `crates/agents/src/claude_stream.rs`; modify `generic_command.rs`, `lib.rs`

**Interfaces (produces):**
- `live_command(command: &str) -> Option<String>`: the command plus ` --output-format stream-json --include-partial-messages --verbose` when its program is `claude`, it uses `-p`/`--print`, sets no `--output-format`, and has no shell operators outside placeholders; else `None`
- `reads_stream_json(command: &str) -> bool`
- `ClaudeStream::push(&mut self, chunk: &str) -> String` (new visible text), `finish(&mut self) -> String`, `reply(&self) -> String`, `session_id(&self) -> Option<&str>`

Used only when a live sink is present, so the CLI and HTTP paths run today's command.

- [x] Parser tests: deltas joined; a line split anywhere; two text blocks separated by a blank line; subagent text skipped (`parent_tool_use_id`); the `result` text is the final reply; without one, the accumulated text is; non-JSON lines pass through; hook and system lines are dropped.
- [x] Command tests: plain and resume commands get flags; a custom `--output-format`, a pipe, another program do not.
- [x] End-to-end test with a fake `claude` script on disk: the sink gets text only, the receipt holds the final reply and session id, and over 64 KB of hook lines do not crowd the reply out.
- [x] See them fail, implement, see them pass, commit.

### Task 3: Stop by id, outcome, 30 minutes

**Files:** `crates/daemon/src/{history,send,lib,catalog}.rs`, `crates/config/src/config.rs`, `apps/desktop/src-tauri/src/main.rs`

**Interfaces (produces):**
- `RunningHandoffs` (`Clone + Default`): `begin(&self, id: &str, cancel: CancelToken) -> RunningGuard`, `stop(&self, id: &str) -> bool`; the guard removes the entry on drop
- `Daemon.running: RunningHandoffs`; `SendOutcome.stopped: bool`
- Tauri command `stop_handoff(id: String) -> bool`

- [x] Tests: stopping a known id cancels, an unknown or finished id returns false; a stopped outcome has `stopped`, `!ok`, error `Stopped`; built-in limits are 1800.
- [x] See them fail, implement, see them pass, commit. The tray shows `■` for stopped.

### Task 4: Stop and live text in the chat

**Files:** `apps/desktop/ui/src/{App.tsx,components/ChatView.tsx,components/HistoryList.tsx,lib/{types,tauri,format}.ts,styles}`, `test/palette.test.tsx`

**Interfaces:** `stopHandoff(id: string): Promise<boolean>`; `PendingSend.reply: string` (stdout only), `PendingSend.stopping: boolean`; `SendOutcome.stopped?: boolean`; `ChatView` prop `onStop`.

- [x] Tests: live stdout shows as the reply and stderr does not; Stop calls `stop_handoff` with the id; Stop before the id is known is sent when it arrives; a stopped turn keeps its text and says "Stopped", not an error; no notification; history says "Stopped".
- [x] See them fail, implement, see them pass, commit.

### Task 5: Docs and full check

- [x] Update `docs/usage.md`, `docs/configuration.md`, `docs/status.md`, `ARCHITECTURE.md`, `CHANGELOG.md`.
- [x] fmt, clippy `-D warnings`, all Rust and UI tests, lint, build, smoke test.
- [x] Real run: a Claude Code reply arrives in pieces, and Stop ends a real one.
