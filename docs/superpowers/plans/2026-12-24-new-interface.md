# New interface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The message-first palette in translucent blue glass.

**Architecture:** Pure list rules live in `lib/home.ts`. `App.tsx` owns navigation, drafts and conversations. Each screen is a component. The Rust shell only shows, hides and sizes the window.

**Tech Stack:** Tauri 2, React 18, TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-24-palette-redesign-design.md`, part 2.

## Global Constraints

- Window 600 px wide; chat and history cards 500 px high; the list fits its content.
- Order: Needs you, New reply, Working, Ready, unavailable, not installed; then recent, default, name.
- Text at least 4.5:1 on the glass at every opacity. Only the logo's ball and the window size move.
- Sent text is exactly the message plus any files; the clipboard is never read.

## Review Focus

- A list that changes while you type: the selected agent stays selected, and the order holds until reopened.
- Reopening with an unsent message: the agent chosen before is still the one selected.
- `@` inside an email address or path, or matching nobody: stays in the message.
- The agent's own session looking "working" just after it answered you: shows Ready, not Working.
- Dropping good and refused files together: the good ones attach and the refusal is still shown.

## Tasks

### Task 1: List rules
Files: create `ui/src/lib/home.ts`, `ui/src/test/home.test.ts`.
Produces: `agentRow(agent, session, thread)`, `sortRows(rows, recentIds, defaultId)`, `canReceive(row)`, `mentionQuery(text)`, `withoutMention(text)`, `matchRows(rows, query)`, `composeMessage(draft)`, `STATUS_LABEL`.
- [x] Failing tests, implementation, passing tests

### Task 2: Home and chat
Files: `App.tsx`, `components/{AgentList,ChatView,Composer,ApprovalCard}.tsx`, `lib/{types,tauri,usePaletteSize}.ts`, `test/palette.test.tsx`.
Consumes: Task 1. Produces: `Draft { text, files }`, `ChatThread.draft`.
- [x] Failing tests, implementation, passing tests

### Task 3: History, first launch, shortcuts
Files: `components/{HistoryList,ResultPanel,WelcomeOverlay,ErrorState}.tsx`, delete `ShortcutSheet.tsx`, `Settings.tsx`, `settings/GeneralSection.tsx`.
- [x] Failing tests, implementation, passing tests

### Task 4: Look
Files: `styles/{tokens,palette,settings}.css`, `test/contrast.test.ts` (reads the tokens; every text colour on the glass over black and white at 40% and 100% opacity).
- [x] Failing test, implementation, passing test

### Task 5: Window
Files: `src-tauri/src/main.rs`. The hotkey hides a focused window and emits `palette:hidden`; `open_settings_window(tab)`; width 600; `set_palette_height(height)`.
- [x] Build, run the real app in light and dark

### Task 6: Docs
Files: `README.md`, `ARCHITECTURE.md`, `docs/{usage,status,configuration}.md`, `brand/README.md`, demo recordings.
- [x] Update, full checks, pull request
