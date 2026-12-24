# Current status (V1 vertical slice)

Implemented and verified end-to-end:

- ✅ Background daemon with local HTTP API (`127.0.0.1:47444`)
- ✅ Global hotkey shows and hides a message-first palette: write or drop something, pick an agent, `Enter`; handoffs run off the UI thread
- ✅ Agent list ordered by who needs you (needs you, new reply, working, ready, unavailable, not installed), each row saying what a send will do; `↑↓`, `⌘1`–`⌘9` or `@name`; labels update live, the order holds while you look
- ✅ One conversation and one unsent draft per agent, kept until you quit
- ✅ Settings window (lazy-created; menu bar / `⌘,` / tray / palette gear) with Overlay traffic-light chrome: General (appearance, window opacity for palette + Settings, live shortcut re-register, launch at startup, notifications), Agents, Privacy, About
- ✅ Native macOS Liquid Glass UI in light and dark, San Francisco type and the system blue; text keeps 4.5:1 contrast at every opacity setting; the logo's ball moves while an agent works, nothing else does; "the pass" app icon + macOS template tray icon (brand kit in `brand/`)
- ✅ Standardized Capture object (drag-and-drop text/files, CLI/API captures) — the palette sends messages verbatim; the clipboard is never read
- ✅ Generic command agent adapter (`{PROMPT}`, `{PROMPT_FILE}`, stdin) + registry
- ✅ Concurrent agent stdout/stderr drain, output caps, process-group timeout (Unix)
- ✅ Stop a running handoff from its chat, keeping the partial reply and the session
- ✅ Chat delivers messages verbatim into the resumed session (`ask` template, no preamble) — dropped files are attached below the message, and nothing sends without an explicit `Enter`
- ✅ Live handoff feedback: stream-derived phase timeline (sending context → agent responding →
  wrapping up), per-turn collapsible activity (each exchange reports its own
  prompt-size / first-response / output stats), replies rendered as Markdown with Copy /
  Ask again under each, and results that stay in the thread
- ✅ First launch lists the agents found on the computer, with one-press Add, and teaches the hotkey
- ✅ Drag-and-drop capture (text, text files, images by path) via DOM events + native `tauri://drag-*` file events
- ✅ Searchable session history (`⌘Y`): keep chatting, copy, ask again or another agent, and Clear history
- ✅ Native macOS notifications (banners belong to Handover; clicking activates the app — `osascript` kept only as a permission-denied fallback)
- ✅ Privacy exclusions (case-insensitive), symlink-leaf refusal, path-only notes for large/binary files
- ✅ Local API bearer token for mutating routes; `GET /agents` redacts command lines
- ✅ Safe config recovery (parse errors backed up only after a successful rename)
- ✅ CLI: `status`, `agents`, `actions`, `sessions`, `send`, `attach`, `approve`, bare pipe / stdin
- ✅ Demo echo agent for end-to-end verification without a real agent
- ✅ Session-aware handoff: discovery (filenames+mtimes, cli-list for Hermes), freshest/pinned
  resolution, resume-by-id adapter, and the list says which session a send continues
- ✅ Status layer: working/idle from mtime deltas plus a live process check (`pgrep`) reported by the CLI and API; blocked
  (approval) via the opt-in tail-peek; labels refresh live while the palette is open
- ✅ Provider health: the daemon sniffs each agent's model-provider endpoint (its own
  config — Hermes sessions via `state.db`, so resumed cloud sessions aren't mistaken for
  a down local server) and TCP-probes it cheaply. A doomed send is refused in under a
  second with a plain-language reason instead of hanging for the full timeout; the row
  says so before you send
- ✅ Approval layer: detect → inject (`tty`/`tmux`) → verify-after, fail soft; Approve/Deny in
  the palette and `handover approve` in the CLI
- ✅ Live chat in the palette: threaded conversation that resumes the SAME session (explicit
  `session_id` on every message), messages delivered verbatim (no action preamble — the
  exact text you type is exactly what the agent receives), replies shown as they
  are written when the agent streams them (Claude Code), Markdown replies, and the exact prompt one step away in Recent handoffs
- ✅ 242 Rust unit tests + 117 Vitest/Testing Library tests covering the keyboard-first flows
  and the session/approval/chat/activity layers; `cargo clippy --workspace --all-targets` is
  warning-free (enforced in CI — see [.github/workflows/ci.yml](../.github/workflows/ci.yml))
- ✅ Production Content Security Policy (never disabled); prompt temp-cache dir overridable with `HANDOVER_PROMPT_CACHE_DIR` for sandboxed CI

Planned next: screenshot capture, OpenAI-compatible agent adapter, frontmost-app
context, component-wise `openat` path walks, and persisted SQLite history with 7-day
retention (session-only history exists today).

← [Back to the README](../README.md)
