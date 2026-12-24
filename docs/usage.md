# Using the palette

- **Hotkey**: press `⌘⇧A` (macOS) / `Super+Shift+A` (Linux) from any app. Press it again to hide
  the palette and return to that app. It opens where you left it, or on the list after ten
  minutes with nothing running. The clipboard is never read.
- **Write first**: the message box is ready as soon as the palette opens. `Enter` hands the
  message to the selected agent, exactly as you wrote it (`Shift+Enter` starts a new line).
  With an empty box, `Enter` opens that agent's chat. The line at the bottom always says which.
- **Choose an agent** with `↑↓`, a click, or `⌘1` to `⌘9`. Or type `@` and part of a name anywhere
  in the message; the name is left out of what is sent. If nobody matches, it stays as text.
- **The list** puts whoever needs you first:
  - **Needs you**: waiting for your answer, with its question. The answer goes in its chat.
  - **New reply**: it answered while you were elsewhere, with the first line.
  - **Working**: on your message, or busy in its own session.
  - **Ready**: what a send will do, such as *Continues your session from 1:43 PM* or *Starts a
    new session*.
  - **Unavailable**: its model provider can't be reached, with the reason.

  Agents that aren't installed come last. Within a group, recently used agents come first, then
  your default. Labels update while you look; the order only changes the next time you open the
  list, so nothing moves under your cursor.
- **Agents that can't take a message now** (waiting for you, working, or unavailable) don't get
  it: their chat opens with your text in the reply box, to send when you choose.
- **Drag & drop**: drop files or selected text anywhere on the palette. Text goes into the
  message, files are attached below it: text files with their contents (up to 1 MB), images by
  their path. A file that can't be read is refused with the reason.
- **Unsent text is kept**: the list keeps its message when you hide the palette, and each chat
  keeps its own.
- **First launch** shows the agents found on your computer, with **Add** for those that aren't
  set up yet, and the hotkey to press.
- **Settings**: the gear, `⌘,`, or the menu bar icon. General (appearance, window opacity,
  shortcut, launch at startup, notifications, all keyboard shortcuts), Agents, Privacy and
  About. `?` in an empty message box goes straight to the shortcuts.

Next time it is usually `⌘⇧A`, write, `Enter`.

## Handoff feedback

You are never left wondering what happened after the handoff:

- **Working**: the chat shows how long the agent has been at it, and the reply as it arrives
  (Claude Code writes it word by word, other agents send it whole). You can write your next
  message meanwhile. Go back to the list, chat with another agent, or press the hotkey: the
  agent carries on, a **native notification** tells you when it answers, and the reply is in
  that agent's chat, which is kept until you quit Handover.
- **Stop** — ends the agent's work, including anything it started. It gets two seconds to finish
  cleanly, then it is closed. Text that had arrived stays in the chat, marked *Stopped*, and the
  session is kept, so you can carry on with a new message.
- **Activity** — every exchange carries its own collapsible **Activity** section (in the line
  under the reply) holding the raw agent output plus a phase
  timeline (Sending context → Agent responding → Wrapping up) and real measurements: the rendered
  **prompt size**, **time to first response**, and live **output volume**. The phase is *derived
  from the output stream*, not guessed: no output yet is "Sending context", flowing output is
  "Agent responding", and output that goes quiet for 3s is "Wrapping up" — reverting the moment
  output resumes, so a slow agent never looks finished. Every number is measured (prompt bytes in
  Rust, response/output timings from the event stream); nothing is estimated.
- **Answers** are formatted (lists, code blocks with **Copy**, links that open in your browser).
  The line below has **Copy**, **Ask again** (sends the same message once more), the time and how
  long it took. A failure says what went wrong in plain words, with the agent's output one click
  away.
- **History** (`⌘Y`): your last 10 messages of this run, searchable. Open one to keep chatting,
  copy the answer, ask again, or send it to another agent, and to see the exact text that was
  sent. The menu bar icon lists them too. History is in memory only and goes when you quit;
  persisted history (SQLite + retention) is planned.

← [Back to the README](../README.md)
