//! Handover CLI.
//!
//! The CLI is a thin client of the running Handover daemon — it contains
//! no application logic of its own. Everything is orchestrated by the daemon
//! over the local HTTP API.
//!
//! ```
//! handover status
//! handover agents
//! handover actions
//! handover send "Fix this error"
//! handover send ./screenshot.png
//! cat error.log | handover
//! ```

use std::io::{IsTerminal, Read};
use std::time::Duration;

use serde_json::{json, Value};

const DEFAULT_PORT: u16 = 47444;

const HELP: &str = "\
Handover CLI — hand anything to an AI agent in seconds.

Usage:
  handover status                 Show daemon status and agent availability
  handover agents                 List configured agents
  handover actions                List available actions
  handover sessions               List live agent sessions (freshest first, with activity)
  handover send [text|file...]    Send a capture to an agent
       --agent <id>                Agent to use (default: your preference, else default agent)
       --action <id>               Action to use (default: ask)
       --session <id>              Resume into this live session (overrides pinned/freshest)
       --print-prompt              Print the prompt that would be sent, without sending
  handover attach <agent> [id]    Pin a session so handoffs resume into it
       --unpin                     Clear the pin (freshest-first resumes)
       --tty <dev>                 Record the approval target (default: auto-detect your tty)
  handover approve <agent> [id]   Approve a blocked session (opt-in, per agent)
       --deny                      Deny instead of approve
  handover help                   Show this help

Examples:
  handover send \"Fix this error\"
  handover send ./screenshot.png --action explain --agent qwen-local
  handover send --session 20260812_130220_dbf5cf \"keep going on that\"
  handover sessions
  handover attach hermes          # run inside a Hermes session to pin it
  handover approve codex          # approve the blocked codex session
  cat error.log | handover
  handover status

Environment:
  HANDOVER_PORT           daemon port (default 47444)
  HANDOVER_HOST           daemon host (default 127.0.0.1)
  HANDOVER_TOKEN          override local API bearer token (default: read from config dir)
  HANDOVER_TIMEOUT_SECS   override HTTP wait for /send and /render (seconds, min 30).
                           Default: daemon max agent timeout + 60s grace (at least 180s)
";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => {}
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(1);
        }
    }
}

fn run(args: &[String]) -> Result<(), String> {
    let Some(first) = args.first() else {
        // `cat error.log | handover` (no subcommand, non-TTY stdin) → send.
        // Interactive bare `handover` still prints help.
        if !std::io::stdin().is_terminal() {
            return cmd_send(&[]);
        }
        print!("{HELP}");
        return Ok(());
    };
    match first.as_str() {
        "status" => cmd_status(),
        "agents" => cmd_agents(),
        "actions" => cmd_actions(),
        "sessions" => cmd_sessions(),
        "attach" => cmd_attach(&args[1..]),
        "approve" => cmd_approve(&args[1..]),
        "send" => cmd_send(&args[1..]),
        "help" | "--help" | "-h" => {
            print!("{HELP}");
            Ok(())
        }
        other if other.starts_with('-') => {
            print!("{HELP}");
            Err(format!("Unknown option `{other}`"))
        }
        // `handover "some text"` — treat remaining args as send input.
        _ => cmd_send(args),
    }
}

fn cmd_status() -> Result<(), String> {
    let status = request("GET", "/status", None)?;
    let agents = request("GET", "/agents", None)?;

    println!(
        "Handover daemon: {}",
        if status["daemon"].as_bool().unwrap_or(false) {
            "running"
        } else {
            "unknown"
        }
    );
    println!("Version:  {}", status["version"].as_str().unwrap_or("?"));
    println!("Platform: {}", status["platform"].as_str().unwrap_or("?"));
    println!("Port:     {}", status["port"].as_u64().unwrap_or(0));
    println!("Actions:  {}", status["actions"].as_u64().unwrap_or(0));
    println!(
        "Config:   {}",
        status["config_path"].as_str().unwrap_or("?")
    );
    println!();

    if let Some(list) = agents.as_array() {
        if list.is_empty() {
            println!(
                "Agents: none configured (edit {})",
                handover_config::Config::config_path_display()
            );
        } else {
            println!("Agents:");
            for item in list {
                let name = item["meta"]["name"].as_str().unwrap_or("?");
                let id = item["meta"]["id"].as_str().unwrap_or("?");
                let available = item["status"]["available"].as_bool().unwrap_or(false);
                let detail = item["status"]["detail"].as_str().unwrap_or("");
                let state = if available {
                    "available".to_string()
                } else {
                    format!("not available — {detail}")
                };
                println!("  {id:<20} {name:<24} {state}");
            }
        }
    }
    Ok(())
}

fn cmd_agents() -> Result<(), String> {
    let agents = request("GET", "/agents", None)?;
    let list = agents.as_array().ok_or("Unexpected agents response")?;
    if list.is_empty() {
        println!(
            "No agents configured. Edit {} and restart.",
            handover_config::Config::config_path_display()
        );
        return Ok(());
    }
    for item in list {
        let id = item["meta"]["id"].as_str().unwrap_or("?");
        let name = item["meta"]["name"].as_str().unwrap_or("?");
        let kind = item["meta"]["kind"].as_str().unwrap_or("?");
        let available = item["status"]["available"].as_bool().unwrap_or(false);
        let summary = item["meta"]["config_summary"].as_str().unwrap_or("");
        // Adapter compat: which agent version this adapter's CLI assumptions
        // were verified against. Printed so a drift report can be weighed
        // against the version the user actually has.
        let compat = item["meta"]["compat"].as_str().unwrap_or("");
        println!(
            "{id}\t{name}\t[{kind}]\t{}: {}{}",
            if available {
                "available"
            } else {
                "unavailable"
            },
            item["status"]["detail"].as_str().unwrap_or(""),
            trailing_columns(summary, compat)
        );
    }
    Ok(())
}

/// The optional summary and compat columns of `handover agents`. Compat is
/// always the fifth column, so an empty summary still gets its tab when compat
/// follows it; with neither, the line ends after the status column.
fn trailing_columns(summary: &str, compat: &str) -> String {
    match (summary.is_empty(), compat.is_empty()) {
        (true, true) => String::new(),
        (false, true) => format!("\t{summary}"),
        _ => format!("\t{summary}\t{compat}"),
    }
}

fn cmd_actions() -> Result<(), String> {
    let actions = request("GET", "/actions", None)?;
    let list = actions.as_array().ok_or("Unexpected actions response")?;
    for item in list {
        println!(
            "{}: {} — {}",
            item["id"].as_str().unwrap_or("?"),
            item["name"].as_str().unwrap_or("?"),
            item["description"].as_str().unwrap_or("")
        );
    }
    Ok(())
}

fn cmd_sessions() -> Result<(), String> {
    let sessions = request("GET", "/sessions", None)?;
    let list = sessions.as_array().ok_or("Unexpected sessions response")?;
    if list.is_empty() {
        println!("No live sessions. Start an agent session, then open Handover.");
        return Ok(());
    }
    println!("Live sessions (freshest first):");
    for item in list {
        let agent = item["agent_id"].as_str().unwrap_or("?");
        let sid = item["session_id"].as_str().unwrap_or("?");
        let updated = item["updated_at"].as_str().unwrap_or("");
        let size = item["size_bytes"].as_u64();
        let size_str = size.map(|n| format!(" · {n} B")).unwrap_or_default();
        // Blocked (at an approval prompt) is the most important state — it
        // wins the status column; working/idle derive from mtime.
        let blocked = item["blocked"].as_bool().unwrap_or(false);
        let state = if blocked {
            "blocked".to_string()
        } else {
            item["activity"].as_str().unwrap_or("?").to_string()
        };
        println!(
            "  {agent:<12} {state:<9} {:<10} {sid}{size_str}",
            session_time(updated)
        );
    }
    Ok(())
}

/// Pins a session so handoffs resume into it: `handover attach <agent> [id]`.
/// With no id, the freshest live session for the agent is pinned — the "run
/// inside a session" flow. `--unpin` clears the pin (freshest-first resumes).
/// When run inside the agent's terminal, the current tty is recorded as the
/// approval target so Approve/Deny can inject into that session.
fn cmd_attach(args: &[String]) -> Result<(), String> {
    let mut unpin = false;
    let mut tty_override: Option<String> = None;
    let mut positional: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--unpin" => unpin = true,
            "--tty" => {
                i += 1;
                tty_override = Some(
                    args.get(i)
                        .cloned()
                        .ok_or("--tty requires a device path (e.g. /dev/ttys002)")?,
                );
            }
            other if other.starts_with("--") => return Err(format!("Unknown option `{other}`")),
            value => positional.push(value.to_string()),
        }
        i += 1;
    }
    let agent_id = positional
        .first()
        .cloned()
        .ok_or("Usage: handover attach <agent-id> [session-id] [--tty <dev>]")?;
    if unpin {
        request(
            "POST",
            "/sessions/unpin",
            Some(json!({ "agent_id": agent_id })),
        )?;
        println!("✓ Unpinned {agent_id} — session awareness resumes freshest-first");
        return Ok(());
    }
    let mut body = json!({ "agent_id": agent_id });
    if let Some(sid) = positional.get(1) {
        body["session_id"] = json!(sid);
    }
    // Record the tty this command runs on (the agent's terminal), so the
    // approval layer knows where to inject. Explicit --tty wins.
    let tty = tty_override.or_else(current_tty);
    if let Some(t) = &tty {
        body["tty"] = json!(t);
    }
    let res = request("POST", "/sessions/pin", Some(body))?;
    let sid = res["session_id"].as_str().unwrap_or("?");
    println!("✓ Pinned {agent_id} → session {sid}");
    if let Some(t) = tty {
        println!("  Approval target recorded: {t}");
    }
    println!("  Handoffs will resume into it while it stays live.");
    Ok(())
}

/// The tty device this process is attached to (e.g. `/dev/ttys002`), via the
/// `tty` utility. Returns `None` when stdin is not a terminal.
fn current_tty() -> Option<String> {
    let output = std::process::Command::new("sh")
        .args(["-c", "tty"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let tty = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if tty.is_empty() || tty == "not a tty" {
        None
    } else {
        Some(tty)
    }
}

/// Approves or denies a blocked session (opt-in, per agent): `handover
/// approve <agent> [session] [--deny]`. The daemon re-checks the session is
/// still blocked, injects via the configured channel, and verifies the
/// transcript resumes — success is only claimed when verified.
fn cmd_approve(args: &[String]) -> Result<(), String> {
    let mut deny = false;
    let mut positional: Vec<String> = Vec::new();
    for arg in args {
        match arg.as_str() {
            "--deny" => deny = true,
            other if other.starts_with("--") => return Err(format!("Unknown option `{other}`")),
            value => positional.push(value.to_string()),
        }
    }
    let agent_id = positional
        .first()
        .cloned()
        .ok_or("Usage: handover approve <agent-id> [session-id] [--deny]")?;
    // No explicit session → the freshest live session for the agent.
    let session_id = positional.get(1).cloned().unwrap_or_else(|| {
        let sessions = request("GET", "/sessions", None).unwrap_or(Value::Null);
        sessions
            .as_array()
            .and_then(|list| list.iter().find(|s| s["agent_id"] == agent_id))
            .and_then(|s| s["session_id"].as_str().map(|x| x.to_string()))
            .unwrap_or_default()
    });
    if session_id.is_empty() {
        return Err(format!(
            "No live session for `{agent_id}`. Run `handover sessions` to list them."
        ));
    }
    let res = request(
        "POST",
        "/sessions/approve",
        Some(json!({
            "agent_id": agent_id,
            "session_id": session_id,
            "approve": !deny,
        })),
    )?;
    let verified = res["verified"].as_bool().unwrap_or(false);
    let message = res["message"].as_str().unwrap_or("");
    if verified {
        println!("✓ {message}");
        Ok(())
    } else {
        // Fail soft: the decision was sent but not confirmed — surface it.
        println!("⚠ {message}");
        Ok(())
    }
}

/// "2:14pm"-style local time for a session listing (parse-fail-safe).
fn session_time(iso: &str) -> String {
    session_time_at(iso, chrono::Local::now())
}

/// `3:34PM` for a session active today, `Oct 3` for an earlier day, so an old
/// session never reads as if it just ran.
fn session_time_at<Tz: chrono::TimeZone>(iso: &str, now: chrono::DateTime<Tz>) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(iso) else {
        return "?".to_string();
    };
    let local = parsed.with_timezone(&now.timezone());
    if local.date_naive() == now.date_naive() {
        local.format("%-I:%M%p").to_string()
    } else {
        local.format("%b %-d").to_string()
    }
}

fn cmd_send(args: &[String]) -> Result<(), String> {
    let mut agent_id: Option<String> = None;
    let mut action_id = "ask".to_string();
    let mut session_id: Option<String> = None;
    let mut print_prompt = false;
    let mut positional: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--agent" => {
                i += 1;
                agent_id = Some(args.get(i).cloned().ok_or("--agent requires an agent id")?);
            }
            "--action" => {
                i += 1;
                action_id = args
                    .get(i)
                    .cloned()
                    .ok_or("--action requires an action id")?;
            }
            "--session" => {
                i += 1;
                session_id = Some(
                    args.get(i)
                        .cloned()
                        .ok_or("--session requires a session id")?,
                );
            }
            "--print-prompt" => print_prompt = true,
            other if other.starts_with("--") => return Err(format!("Unknown option `{other}`")),
            value => positional.push(value.to_string()),
        }
        i += 1;
    }

    let capture = build_capture(&positional)?;
    let body = json!({
        "action_id": action_id,
        "agent_id": agent_id,
        "session_id": session_id,
        "capture": capture,
    });

    if print_prompt {
        let rendered = request(
            "POST",
            "/render",
            Some(json!({
                "action_id": action_id,
                "capture": capture,
            })),
        )?;
        print!("{}", rendered["prompt"].as_str().unwrap_or(""));
        if !rendered["prompt"].as_str().unwrap_or("").ends_with('\n') {
            println!();
        }
        return Ok(());
    }

    let result = request("POST", "/send", Some(body))?;
    let ok = result["ok"].as_bool().unwrap_or(false);
    let agent = result["agent_name"].as_str().unwrap_or("?");

    if ok {
        let ms = result["receipt"]["duration_ms"].as_u64().unwrap_or(0);
        println!("✓ Handed off to {agent} ({action_id}) in {ms} ms");
        if let Some(sid) = result["session_id"].as_str() {
            if !sid.is_empty() {
                println!("  session: {sid}");
            }
        }
        if let Some(detail) = result["receipt"]["detail"].as_str() {
            if !detail.is_empty() {
                println!("  {detail}");
            }
        }
        Ok(())
    } else {
        let error = result["error"].as_str().unwrap_or("Unknown error");
        Err(format!("✗ {error}"))
    }
}

/// Builds the capture JSON sent to the daemon. The daemon normalizes it and
/// (for file captures) reads + validates the file against privacy exclusions.
fn build_capture(positional: &[String]) -> Result<Value, String> {
    let stdin_is_terminal = std::io::stdin().is_terminal();

    let (content, source_kind) = if !positional.is_empty() {
        let value = positional.join(" ");
        let path = std::path::Path::new(&value);
        // Multiple existing files are ambiguous (one capture carries one
        // path): fail loud instead of silently sending "a.log b.log" as text.
        if positional.len() > 1 && !path.is_file() {
            let files: Vec<&str> = positional
                .iter()
                .filter(|a| std::path::Path::new(a).is_file())
                .map(String::as_str)
                .collect();
            if files.len() >= 2 {
                return Err(format!(
                    "Multiple files ({}). Send one at a time — e.g. `handover send {}`.",
                    files.join(", "),
                    files[0]
                ));
            }
        }
        if path.is_file() {
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            if matches!(
                ext.as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic"
            ) {
                (
                    json!({"type": "image", "path": value, "text": null}),
                    "file",
                )
            } else {
                (json!({"type": "file", "path": value, "text": null}), "file")
            }
        } else {
            (
                json!({"type": "text", "text": value, "path": null}),
                "manual",
            )
        }
    } else if !stdin_is_terminal {
        let mut buffer = String::new();
        std::io::stdin()
            .read_to_string(&mut buffer)
            .map_err(|e| format!("Could not read stdin: {e}"))?;
        if buffer.trim().is_empty() {
            return Err("No input received from stdin.".to_string());
        }
        (
            json!({"type": "text", "text": buffer, "path": null}),
            "terminal",
        )
    } else {
        return Err(
            "No input. Pass text, a file path, or pipe stdin — e.g. `cat error.log | handover send`."
                .to_string(),
        );
    };

    // Useful, cheap context (Phase 7 light): working directory + git branch.
    let mut metadata = json!({});
    if let Ok(cwd) = std::env::current_dir() {
        metadata["working_directory"] = json!(cwd.to_string_lossy());
        if let Some(branch) = git_branch(&cwd) {
            metadata["git_branch"] = json!(branch);
        }
    }

    Ok(json!({
        "source": {"type": source_kind, "application": "handover-cli"},
        "content": content,
        "metadata": metadata,
    }))
}

fn git_branch(dir: &std::path::Path) -> Option<String> {
    let output = std::process::Command::new("git")
        .arg("branch")
        .arg("--show-current")
        .current_dir(dir)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if branch.is_empty() {
        None
    } else {
        Some(branch)
    }
}

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

fn daemon_url() -> String {
    let host = std::env::var("HANDOVER_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port = std::env::var("HANDOVER_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(DEFAULT_PORT);
    format!("http://{host}:{port}")
}

/// Resolves the local API bearer token: env override, else the token file
/// next to the platform config (created by the daemon/desktop on first run).
fn api_token() -> Option<String> {
    if let Ok(token) = std::env::var("HANDOVER_TOKEN") {
        let trimmed = token.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    handover_config::Config::load_api_token()
}

/// How long the CLI will wait for the daemon on long operations (`/send`).
/// Prefer the daemon's max agent timeout (+ grace) so a 300s agent is not
/// cut off by a shorter HTTP client timeout.
fn http_timeout_for(path: &str) -> Duration {
    // Quick GETs and light POSTs don't need multi-minute budgets.
    let long_op = path == "/send" || path == "/render";
    if !long_op {
        return Duration::from_secs(30);
    }
    if let Ok(secs) = std::env::var("HANDOVER_TIMEOUT_SECS") {
        if let Ok(n) = secs.parse::<u64>() {
            return Duration::from_secs(n.max(30));
        }
    }
    // Probe /status for max_agent_timeout_secs when possible (short timeout).
    let from_daemon = fetch_max_agent_timeout_secs().unwrap_or(120);
    // Agent may run for max_agent_timeout_secs; add grace for IPC/serialization.
    Duration::from_secs(from_daemon.saturating_add(60).max(180))
}

/// HTTP client for the local daemon. An HTTP error status is an ordinary
/// response here, because its body holds the daemon's own error message.
/// Proxy settings from the environment are ignored: requests carry the API
/// token, so they must go straight to the daemon.
fn http_agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .proxy(None)
        .build()
        .new_agent()
}

/// Reads the whole body. ureq stops at 10 MB by default, which a reply that
/// includes captured content can pass.
fn read_json(response: &mut ureq::http::Response<ureq::Body>) -> Result<Value, ureq::Error> {
    response
        .body_mut()
        .with_config()
        .limit(u64::MAX)
        .read_json()
}

fn fetch_max_agent_timeout_secs() -> Option<u64> {
    let agent = http_agent(Duration::from_secs(5));
    let url = format!("{}/status", daemon_url());
    let mut req = agent.get(&url);
    if let Some(t) = api_token() {
        req = req.header("Authorization", &format!("Bearer {t}"));
    }
    let mut resp = req.call().ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v = read_json(&mut resp).ok()?;
    v.get("max_agent_timeout_secs")
        .and_then(|x| x.as_u64())
        .or_else(|| v.get("default_agent_timeout_secs").and_then(|x| x.as_u64()))
}

fn request(method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    request_to(
        &daemon_url(),
        api_token(),
        http_timeout_for(path),
        method,
        path,
        body,
    )
}

fn request_to(
    base: &str,
    token: Option<String>,
    timeout: Duration,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let agent = http_agent(timeout);
    let url = format!("{base}{path}");

    let response = match method {
        "GET" => {
            let mut req = agent.get(&url);
            if let Some(ref t) = token {
                req = req.header("Authorization", &format!("Bearer {t}"));
            }
            req.call()
        }
        "POST" => {
            let mut req = agent.post(&url);
            if let Some(ref t) = token {
                req = req.header("Authorization", &format!("Bearer {t}"));
            }
            req.send_json(body.unwrap_or(Value::Null))
        }
        _ => return Err(format!("Unsupported method {method}")),
    };

    match response {
        Ok(mut r) if r.status().as_u16() < 400 => {
            read_json(&mut r).map_err(|e| format!("Bad response from daemon: {e}"))
        }
        Ok(mut r) => {
            let code = r.status().as_u16();
            let body = read_json(&mut r).unwrap_or(Value::Null);
            let message = body
                .get("error")
                .and_then(|e| e.as_str())
                .unwrap_or("unknown error");
            if code == 401 {
                Err(format!(
                    "{message} (HTTP {code})\nTip: ensure the desktop app or daemon has created {} (or set HANDOVER_TOKEN).",
                    handover_config::Config::api_token_path().display()
                ))
            } else {
                Err(format!("{message} (HTTP {code})"))
            }
        }
        Err(ureq::Error::Timeout(_)) => {
            Err(format!(
                "Timed out waiting for the daemon after {}s while calling {path}.\n\
The agent may still be running on the daemon. Increase HANDOVER_TIMEOUT_SECS \
or lower the agent's timeout_secs in config.",
                timeout.as_secs()
            ))
        }
        Err(e) => Err(format!(
            "Cannot reach the Handover daemon at {url} ({e}).\nStart Handover (the menu-bar app) or run `handover-daemon` in a terminal."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::{request_to, session_time_at, trailing_columns};
    use serde_json::{json, Value};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc::{channel, Receiver};
    use std::time::Duration;

    /// Answers one request with `status` and `body` after `delay`, and hands
    /// back the raw request it received.
    fn serve_once(status: &str, body: String, delay: Duration) -> (String, Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_millis(200)))
                .unwrap();
            let mut seen = Vec::new();
            let mut buf = [0u8; 4096];
            while let Ok(n) = stream.read(&mut buf) {
                seen.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&seen);
                let done = text.split_once("\r\n\r\n").is_some_and(|(head, rest)| {
                    head.starts_with("GET") || serde_json::from_str::<Value>(rest).is_ok()
                });
                if n == 0 || done {
                    break;
                }
            }
            let _ = tx.send(String::from_utf8_lossy(&seen).into_owned());
            std::thread::sleep(delay);
            let _ = stream.write_all(response.as_bytes());
        });
        (base, rx)
    }

    fn call(base: &str, method: &str, body: Option<Value>) -> Result<Value, String> {
        let token = Some("test-token".to_string());
        request_to(base, token, Duration::from_secs(5), method, "/x", body)
    }

    #[test]
    fn get_sends_the_token_and_returns_the_json() {
        let (base, seen) = serve_once("200 OK", json!({"ok": true}).to_string(), Duration::ZERO);
        assert_eq!(call(&base, "GET", None), Ok(json!({"ok": true})));
        let seen = seen.recv().unwrap().to_lowercase();
        assert!(seen.starts_with("get /x "), "{seen}");
        assert!(seen.contains("authorization: bearer test-token"), "{seen}");
    }

    #[test]
    fn post_sends_the_token_and_a_json_body() {
        let (base, seen) = serve_once("200 OK", "{}".into(), Duration::ZERO);
        assert_eq!(call(&base, "POST", Some(json!({"a": 1}))), Ok(json!({})));
        let seen = seen.recv().unwrap().to_lowercase();
        assert!(seen.starts_with("post /x "), "{seen}");
        assert!(seen.contains("authorization: bearer test-token"), "{seen}");
        assert!(seen.contains("content-type: application/json"), "{seen}");
        let body = seen.split_once("\r\n\r\n").unwrap().1;
        assert_eq!(
            serde_json::from_str::<Value>(body).unwrap(),
            json!({"a": 1})
        );
    }

    #[test]
    fn daemon_errors_keep_their_message_and_code() {
        let body = json!({"error": "no such agent"}).to_string();
        let (base, _seen) = serve_once("404 Not Found", body, Duration::ZERO);
        assert_eq!(
            call(&base, "GET", None),
            Err("no such agent (HTTP 404)".to_string())
        );
    }

    #[test]
    fn a_rejected_token_says_where_the_token_lives() {
        let body = json!({"error": "unauthorized"}).to_string();
        let (base, _seen) = serve_once("401 Unauthorized", body, Duration::ZERO);
        let err = call(&base, "POST", None).unwrap_err();
        assert!(err.starts_with("unauthorized (HTTP 401)"), "{err}");
        assert!(err.contains("api_token"), "{err}");
    }

    #[test]
    fn a_slow_daemon_is_reported_as_a_timeout() {
        let (base, _seen) = serve_once("200 OK", "{}".into(), Duration::from_secs(3));
        let limit = Duration::from_millis(300);
        let err = request_to(&base, None, limit, "GET", "/x", None).unwrap_err();
        assert!(err.starts_with("Timed out waiting for the daemon"), "{err}");
    }

    #[test]
    fn a_stopped_daemon_is_reported_as_unreachable() {
        // Bind then drop, so the port is known to be closed.
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let err = call(&format!("http://127.0.0.1:{port}"), "GET", None).unwrap_err();
        assert!(err.starts_with("Cannot reach the Handover daemon"), "{err}");
    }

    #[test]
    fn large_responses_are_read_whole() {
        let text = "a".repeat(11 * 1024 * 1024);
        let (base, _seen) = serve_once("200 OK", json!({ "t": text }).to_string(), Duration::ZERO);
        let got = call(&base, "GET", None).unwrap();
        assert_eq!(got["t"].as_str().map(str::len), Some(text.len()));
    }

    #[test]
    fn a_proxy_in_the_environment_is_ignored() {
        // Requests carry the API token, so they must go straight to the daemon.
        // Port 1 refuses connections: using the proxy would fail the request.
        for name in ["ALL_PROXY", "HTTP_PROXY", "http_proxy"] {
            std::env::set_var(name, "http://127.0.0.1:1");
        }
        let (base, _seen) = serve_once("200 OK", "{}".into(), Duration::ZERO);
        assert_eq!(call(&base, "GET", None), Ok(json!({})));
    }

    #[test]
    fn compat_stays_in_the_fifth_column() {
        assert_eq!(trailing_columns("", ""), "");
        assert_eq!(trailing_columns("cmd", ""), "\tcmd");
        assert_eq!(
            trailing_columns("cmd", "adapter: 1.0"),
            "\tcmd\tadapter: 1.0"
        );
        // No summary: an empty column keeps compat where scripts expect it.
        assert_eq!(trailing_columns("", "adapter: 1.0"), "\t\tadapter: 1.0");
    }

    #[test]
    fn session_time_shows_the_date_for_earlier_days() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-10-06T15:34:00+04:00").unwrap();
        assert_eq!(session_time_at("2026-10-06T06:25:30+04:00", now), "6:25AM");
        assert_eq!(session_time_at("2026-10-03T15:34:00+04:00", now), "Oct 3");
        // Same instant, other offset: still judged in `now`'s time zone.
        assert_eq!(session_time_at("2026-10-05T21:00:00+00:00", now), "1:00AM");
        assert_eq!(session_time_at("not a time", now), "?");
    }
}
