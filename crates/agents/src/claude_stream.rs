//! Claude Code's live output.
//!
//! In print mode Claude Code normally prints its whole answer at the end. Asked
//! for `stream-json`, it prints one JSON event per line as it works. This turns
//! those events back into the plain text the rest of Handover expects.

use serde_json::Value;

const STREAM_FLAGS: &str = "--output-format stream-json --include-partial-messages --verbose";

/// One event may hold a whole file the agent read. Longer lines are skipped
/// so output can never grow memory without bound.
const MAX_LINE_BYTES: usize = 8 * 1024 * 1024;

/// The command to run when someone is watching the reply arrive: a plain
/// `claude -p` command plus the flags that make it stream. `None` leaves the
/// command alone: another program, an output format the user chose, or a shell
/// construct the flags could end up on the wrong side of.
pub fn live_command(command: &str) -> Option<String> {
    if has_unquoted_operator(command) {
        return None;
    }
    let mut words = command
        .split_whitespace()
        .skip_while(|w| w.contains('=') && !w.starts_with(['-', '"', '\'']));
    let program = words.next()?.trim_matches(['"', '\'']);
    if program.rsplit('/').next() != Some("claude") {
        return None;
    }
    let words: Vec<&str> = words.collect();
    let prints = words.iter().any(|w| matches!(*w, "-p" | "--print"));
    let keep = words
        .iter()
        .any(|w| *w == "--" || w.starts_with("--output-format"));
    (prints && !keep).then(|| format!("{command} {STREAM_FLAGS}"))
}

fn has_unquoted_operator(command: &str) -> bool {
    let (mut single, mut double, mut escaped) = (false, false, false);
    for c in command.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        match c {
            '\\' if !single => escaped = true,
            '\'' if !double => single = !single,
            '"' if !single => double = !double,
            ';' | '|' | '&' | '<' | '>' | '#' | '\n' if !single && !double => return true,
            _ => {}
        }
    }
    false
}

/// Collects the reply from a stream of events.
#[derive(Default)]
pub struct ClaudeStream {
    line: String,
    skipping: bool,
    /// A new piece of text has begun; it is set apart from the one before it.
    gap: bool,
    text: String,
    result: Option<String>,
    session_id: Option<String>,
}

impl ClaudeStream {
    /// Takes the next piece of output, returns the reply text it adds.
    pub fn push(&mut self, chunk: &str) -> String {
        let shown = self.text.len();
        for part in chunk.split_inclusive('\n') {
            if !self.skipping {
                self.line.push_str(part);
            }
            if part.ends_with('\n') {
                self.end_line();
            } else if self.line.len() > MAX_LINE_BYTES {
                self.line = String::new();
                self.skipping = true;
            }
        }
        self.text[shown..].to_string()
    }

    /// Handles a last line that had no line break.
    pub fn finish(&mut self) -> String {
        let shown = self.text.len();
        self.end_line();
        self.text[shown..].to_string()
    }

    /// The reply: Claude's own final answer, or the text so far when it never
    /// got to one (stopped, crashed).
    pub fn reply(&self) -> String {
        self.result.clone().unwrap_or_else(|| self.text.clone())
    }

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    fn end_line(&mut self) {
        self.skipping = false;
        let line = std::mem::take(&mut self.line);
        if line.trim().is_empty() {
            return;
        }
        match serde_json::from_str::<Value>(&line) {
            Ok(event) if event.is_object() => self.event(&event),
            // Not an event: a warning or an error printed as plain text.
            _ => self.text.push_str(&line),
        }
    }

    fn event(&mut self, event: &Value) {
        // Subagents stream through the same pipe; their text is not the reply.
        if event["parent_tool_use_id"].is_string() {
            return;
        }
        if let Some(id) = event["session_id"].as_str() {
            self.session_id = Some(id.to_string());
        }
        match event["type"].as_str() {
            Some("stream_event") => {
                let inner = &event["event"];
                if inner["content_block"]["type"] == "text" {
                    self.gap = !self.text.is_empty();
                }
                if let Some(text) = inner["delta"]["text"].as_str() {
                    if std::mem::take(&mut self.gap) {
                        self.text.push_str("\n\n");
                    }
                    self.text.push_str(text);
                }
            }
            Some("result") => {
                self.result = event["result"]
                    .as_str()
                    .filter(|r| !r.is_empty())
                    .map(Into::into);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FLAGS: &str = " --output-format stream-json --include-partial-messages --verbose";

    fn delta(text: &str) -> String {
        let text = serde_json::to_string(text).unwrap();
        format!(
            r#"{{"type":"stream_event","event":{{"type":"content_block_delta","delta":{{"type":"text_delta","text":{text}}}}},"parent_tool_use_id":null}}"#
        ) + "\n"
    }

    const TEXT_BLOCK: &str = concat!(
        r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"text","text":""}}}"#,
        "\n"
    );

    #[test]
    fn plain_claude_commands_are_asked_to_stream() {
        for command in [
            r#"claude -p "{PROMPT}""#,
            r#"claude -p "{PROMPT_FILE}""#,
            r#"claude -p "{PROMPT}" --resume {SESSION}"#,
            r#"/opt/homebrew/bin/claude --print "{PROMPT}" --model opus"#,
            r#"FOO=1 claude -p "a && b {PROMPT}""#,
        ] {
            assert_eq!(live_command(command), Some(format!("{command}{FLAGS}")));
        }
    }

    #[test]
    fn other_commands_are_left_alone() {
        for command in [
            r#"codex exec "{PROMPT}""#,
            r#"claude "{PROMPT}""#,
            r#"claude -p "{PROMPT}" --output-format json"#,
            r#"claude -p "{PROMPT}" --output-format=text"#,
            r#"claude -p "{PROMPT}" | tee log"#,
            r#"claude -p < {PROMPT_FILE}"#,
            r#"claude -p "{PROMPT}" > out.txt"#,
            r#"sh -c 'claude -p "{PROMPT}"'"#,
            r#"cd x && claude -p "{PROMPT}""#,
            r#"claude -p -- "{PROMPT}""#,
            r#"claude -p "{PROMPT}" # note"#,
        ] {
            assert_eq!(live_command(command), None, "{command}");
        }
    }

    #[test]
    fn text_arrives_whole_however_the_output_is_cut() {
        let all = delta("Café ") + &delta("\"quoted\"\nline");
        for size in [1, 7, 64, all.len()] {
            let mut stream = ClaudeStream::default();
            let chars: Vec<char> = all.chars().collect();
            let mut seen = String::new();
            for part in chars.chunks(size) {
                seen += &stream.push(&part.iter().collect::<String>());
            }
            seen += &stream.finish();
            assert_eq!(seen, "Café \"quoted\"\nline", "chunks of {size}");
            assert_eq!(stream.reply(), seen);
        }
    }

    #[test]
    fn separate_pieces_of_text_get_a_blank_line_between_them() {
        let mut stream = ClaudeStream::default();
        let input = [TEXT_BLOCK, &delta("Looking."), TEXT_BLOCK, &delta("Done.")].concat();
        assert_eq!(stream.push(&input), "Looking.\n\nDone.");
    }

    #[test]
    fn a_subagents_text_is_not_part_of_the_reply() {
        let mut stream = ClaudeStream::default();
        let nested = delta("inner").replace(":null}", ":\"toolu_1\"}");
        assert_eq!(stream.push(&nested), "");
        assert_eq!(stream.push(&delta("outer")), "outer");
    }

    #[test]
    fn the_final_answer_and_session_come_from_the_result() {
        let mut stream = ClaudeStream::default();
        stream.push(&delta("Looking. Done."));
        let last = r#"{"type":"result","result":"Done.","session_id":"abc"}"#;
        assert_eq!(stream.push(last), "");
        assert_eq!(stream.finish(), "", "the result repeats text already shown");
        assert_eq!(stream.reply(), "Done.");
        assert_eq!(stream.session_id(), Some("abc"));
    }

    #[test]
    fn the_session_is_known_before_the_answer_is() {
        // A stopped request never reaches its result event.
        let mut stream = ClaudeStream::default();
        stream.push("{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"abc\"}\n");
        assert_eq!(stream.session_id(), Some("abc"));
    }

    #[test]
    fn events_without_text_are_dropped_and_plain_lines_are_kept() {
        let mut stream = ClaudeStream::default();
        let input = concat!(
            r#"{"type":"system","subtype":"hook_response","output":"secret noise"}"#,
            "\n",
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"dup"}]}}"#,
            "\n",
            "Credit balance is too low\n"
        );
        assert_eq!(stream.push(input), "Credit balance is too low\n");
        assert_eq!(stream.reply(), "Credit balance is too low\n");
    }
}
