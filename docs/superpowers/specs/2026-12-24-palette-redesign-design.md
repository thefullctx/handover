# Palette redesign

Mockup (the visual reference): <https://claude.ai/artifact/XEz3acscWzMGXxeF57Q7bR>, version "Blue glass".

## Why

Handover is a layer between you and the agents you already run. It should feel as instant and
dependable as Spotlight: write, pick, send, get back to work, and be called back only when an
agent needs you.

## Goals

- Write or drop first, then pick who gets it, without leaving the keyboard.
- The list tells you at a glance which agent needs you, replied, is working, or is ready.
- Leaving never loses anything: replies, drafts and running work survive Esc and the hotkey.
- You can stop a running request.
- Translucent blue glass, readable over any wallpaper in light and dark.

**Not goals:** saved history across restarts, screenshot capture, new agents, turning approval
detection on by default (it reads the end of transcripts, so it stays opt-in), Windows.

**Would make it a failure:** a message going to an agent you didn't mean; rows moving under your
selection; text that fades into the glass; showing progress we can't actually see.

## Approaches considered

1. **Glass, new flow (chosen).** Today's translucent blue style with stronger contrast, and the
   message-first flow.
2. Black and white, new flow. Matches the brand guide more strictly; turned down for the glass.
3. Glass, typing filters agents as today. Smallest change of habit, but you must pick an agent
   before you can write.

For the build: rework the existing React palette on top of the per-agent conversations from
PR #50. A rewrite would discard 97 passing tests for no gain.

## The home screen

- One text box, focused on open, up to 5 lines, then it scrolls. `⇧↵` adds a line.
- Dropped files show as a chip with name, size and a remove button; several chips are allowed.
  Exclusion and size rules are unchanged. Dropped text goes into the box.
- Order: **Needs you**, **New reply**, **Working**, **Ready**, then not installed (dimmed, not
  selectable). Within a group: recently used, then the default agent, then by name.
- Order is fixed when the list opens and while it is visible. Labels update in place; the new
  order applies the next time the list is shown.
- Each row: logo, name, one line of context, status in words. The context line is the pending
  question, the reply's first line, the message being worked on, or what a send will resume
  ("Continues your session from 1:43 PM" / "Starts a new session"). An unreachable model provider
  shows its reason here, with "Unavailable".
- `↵` with a message sends to the selected agent and opens its chat. With no message it opens the
  chat. If that agent is working or waiting for approval, nothing is sent: the chat opens with
  your message in the reply box.
- The footer always names what `↵` will do: "Send to Codex" or "Open Codex".
- `@` plus letters filters agents by name, and is removed from the message when you pick one.
  `@` counts only at the start or after a space, so emails and paths are safe. If nothing matches,
  the text stays part of the message and the full list stays visible.
- `↑↓` choose when the caret is on the first or last line of the message; otherwise they move the
  caret. `⌘1`–`⌘9` open or send to that row directly.
- `esc` hides the window. The draft is kept until sent.

## Chat

- Header: back, logo, name, status, and **Stop** while working.
- The reply box stays editable while the agent works; `↵` sends once it is done.
- Each agent keeps its own unsent text and its conversation until you quit Handover.
- **Stop** ends the agent's whole process group: a polite signal, then a forced one after 2
  seconds. Text already received stays, followed by "Stopped". It is recorded in history as
  stopped, not failed, and sends no notification.
- **Live replies:** text appears as it is written when the agent provides it. Claude Code needs
  its streaming output format, which we will parse. Agents that print their answer in one piece
  keep the working animation and then show the whole reply. We never simulate typing.
- Copy, Ask again, time and duration sit under each reply. Activity (raw output and measurements)
  stays, collapsed.
- Approval card: Approve and Deny, with today's explicit press and verified result.
- With Stop available, the time limit in the built-in agent definitions rises from 5 to 30
  minutes. Limits already in a user's config are left alone.

## Window

- 600 px wide (was 480). The list fits its content; chat and history use a fixed height.
- The hotkey toggles: it hides the window when it is in front, and otherwise opens it where you
  left it. If nothing is in progress and the chat has been hidden for 10 minutes, it opens on the
  list.
- Clicking elsewhere does not hide it, so dragging files in keeps working.

## History, first launch, Settings

- History: `⌘Y` or the footer. Search box, `↑↓`, `↵` opens. It still holds the last 10 handoffs
  of this run, and says so when empty. Retry, copy and send to another agent stay, on the open
  result.
- First launch: agents found on this machine, one sentence, and the hotkey to press. Finding none
  leads to Settings. Agents that need adding can be added there with one press.
- Settings keeps every current control in the new style, including window opacity. `⌘,` opens it,
  and a gear sits next to History in the footer so it can be found with the mouse.
- Shortcuts move from the pop-up sheet to Settings → General. `?` on an empty box opens that page.

## Look

- Native macOS glass stays. System font. Blue marks the selected row, your messages, the primary
  button and switches. Orange and green appear only as status dots, always beside words.
- Body text at least 4.5:1 against the glass over light and dark wallpapers, at every opacity
  setting. "Reduce transparency" gives a solid background.
- Motion: only the logo's ball passing between its posts while an agent works, and the window
  resize. Both stop under "Reduce motion".
- The brand guide's "never an accent colour" rule is about the mark and marketing; it gets a line
  saying the app uses the system blue.

## Delivery

PR #50 merges first. Then two independent pull requests against `main`, in order:

1. **Stop, live replies and the 30-minute limit**, in the daemon and today's interface.
2. **The new interface**: flow, look, history, first launch, Settings, docs and demo recordings.

Every behaviour above gets a test written first. Before the second one is called done, it is run
as the real app on macOS and checked in light and dark, over a bright and a dark wallpaper.
Linux gets the same layout on a solid background.

## Left to the builder

Component boundaries, spacing between the mockup's fixed points, and the exact streaming parser.
