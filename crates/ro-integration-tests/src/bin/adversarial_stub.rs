//! Pure-Rust cross-platform adversarial stub binary for testing `ro review` and `ro certify`
//! across `exec` (`stdin`/`file`/`env`) and `acp-v1` transports.

use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::process;

use serde_json::{json, Value};

fn parse_arg(args: &[String], flag: &str) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == flag {
            return args.get(i + 1).cloned();
        }
        i += 1;
    }
    None
}

fn extract_required_checks(brief: &str) -> Vec<String> {
    for line in brief.lines() {
        if let Some(rest) = line.strip_prefix("Required check IDs:") {
            let trimmed = rest.trim();
            if trimmed == "(none)" || trimmed.is_empty() {
                return Vec::new();
            }
            return trimmed
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
    }
    Vec::new()
}

fn extract_request_id(brief: &str) -> String {
    for line in brief.lines() {
        if let Some(rest) = line.strip_prefix("- Request ID:") {
            return rest.trim().trim_matches('`').to_string();
        }
    }
    env::var("RO_REQUEST_ID").unwrap_or_default()
}

fn build_report_frame(
    request_id: &str,
    goal_id: &str,
    role: &str,
    checks: &[String],
    mode: &str,
) -> String {
    let (all_met, findings, proposed) = match mode {
        "pass" | "tamper" | "acp-pass" => (
            true,
            json!([
                {
                    "severity": "note",
                    "title": "Stub coverage note",
                    "description": format!("Verified via adversarial_stub mode={mode}"),
                    "effort_to_fix": { "effort": "trivial" }
                }
            ]),
            "pass",
        ),
        "fail" => (
            false,
            json!([
                {
                    "severity": "blocking",
                    "title": "Stub blocking defect",
                    "description": "Simulated failing check",
                    "consequence": "Prevents reliable goal delivery",
                    "effort_to_fix": { "effort": "small", "scope_note": "1-2 files + unit test (~15 min)" },
                    "check_ids": checks.first().cloned().into_iter().collect::<Vec<_>>(),
                    "root_cause": "stub_failure",
                    "location": "src/lib.rs:1"
                },
                {
                    "severity": "minor",
                    "title": "Stub minor issue",
                    "description": "Minor formatting quirk",
                    "consequence": "Slightly inconsistent help alignment",
                    "effort_to_fix": { "effort": "trivial" }
                },
                {
                    "severity": "note",
                    "title": "Stub extra note",
                    "description": "Observation recorded on failing run",
                    "effort_to_fix": { "effort": "trivial" }
                }
            ]),
            "fail",
        ),
        "dishonest-pass" => (
            false,
            json!([
                {
                    "severity": "blocking",
                    "title": "Dishonest pass blocker",
                    "description": "Agent tried to propose pass while reporting a blocker",
                    "consequence": "Would sneak blocking bug onto main",
                    "effort_to_fix": { "effort": "medium", "scope_note": "refactor + regression tests" }
                }
            ]),
            "pass",
        ),
        "missing-effort" => (
            false,
            json!([
                {
                    "severity": "minor",
                    "title": "Finding missing effort",
                    "description": "Omitted effort_to_fix field",
                    "consequence": "Triage lacks effort estimate"
                }
            ]),
            "pass",
        ),
        _ => unreachable!("mode {mode} does not emit valid JSON report"),
    };

    let coverage: Vec<Value> = checks
        .iter()
        .enumerate()
        .map(|(i, cid)| {
            let status = if all_met || i > 0 { "met" } else { "not_met" };
            json!({
                "check_id": cid,
                "status": status,
                "rationale": format!("Inspected check {cid} under mode={mode}")
            })
        })
        .collect();

    let payload = json!({
        "protocol": "ro-adversarial/1",
        "request_id": request_id,
        "goal_id": goal_id,
        "role": role,
        "complete": true,
        "coverage": coverage,
        "findings": findings,
        "proposed_verdict": proposed,
    });
    format!(
        "RO_REPORT_BEGIN\n{}\nRO_REPORT_END\n",
        serde_json::to_string_pretty(&payload).expect("serialize stub report")
    )
}

fn read_acp_frame(reader: &mut BufReader<io::StdinLock<'_>>) -> Value {
    let mut line = String::new();
    loop {
        line.clear();
        let n = reader.read_line(&mut line).expect("read acp frame");
        assert!(n > 0, "unexpected EOF waiting for ACP frame");
        let t = line.trim();
        if !t.is_empty() {
            return serde_json::from_str(t).expect("valid ACP JSON-RPC frame");
        }
    }
}

fn write_acp_frame(writer: &mut io::StdoutLock<'_>, frame: &Value) {
    let s = serde_json::to_string(frame).expect("encode ACP frame");
    writeln!(writer, "{s}").expect("write ACP frame");
    writer.flush().expect("flush ACP frame");
}

fn run_acp_session(goal_id: &str, role: &str, mode: &str) {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();

    let init = read_acp_frame(&mut reader);
    assert_eq!(init["method"], "initialize");
    write_acp_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "id": init["id"],
            "result": { "protocolVersion": 1 }
        }),
    );

    let sess = read_acp_frame(&mut reader);
    assert_eq!(sess["method"], "session/new");
    write_acp_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "id": sess["id"],
            "result": { "sessionId": "sess-adv-001" }
        }),
    );

    let prompt = read_acp_frame(&mut reader);
    assert_eq!(prompt["method"], "session/prompt");

    if mode == "acp-tamper-error" {
        fs::write("ro_acp_tamper.txt", b"rogue acp error tamper\n").expect("write acp tamper");
        write_acp_frame(
            &mut writer,
            &json!({
                "jsonrpc": "2.0",
                "id": prompt["id"],
                "error": { "code": -32000, "message": "simulated rpc error after tamper" }
            }),
        );
        return;
    }

    if mode == "acp-partial-eof" {
        write_acp_frame(
            &mut writer,
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": { "type": "text", "text": "RO_REPORT_BEGIN\n{\"protocol\":\"ro-adversarial/1\"" }
                    }
                }
            }),
        );
        // Close stdout unexpectedly before sending session/prompt result.
        return;
    }

    let brief_text = prompt["params"]["prompt"][0]["text"]
        .as_str()
        .expect("prompt text");

    // Verify ReadOnlyGate behavior during adversarial ACP session
    write_acp_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "id": 201,
            "method": "session/request_permission",
            "params": { "kind": "tool", "toolName": "read_file" }
        }),
    );
    let r_read = read_acp_frame(&mut reader);
    assert_eq!(r_read["result"]["outcome"]["optionId"], "allow_once");

    write_acp_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "id": 202,
            "method": "session/request_permission",
            "params": { "kind": "tool", "toolName": "write_file" }
        }),
    );
    let r_write = read_acp_frame(&mut reader);
    assert_eq!(r_write["result"]["outcome"]["optionId"], "reject_once");
    assert_eq!(r_write["result"]["errorCode"], "readonly_harness_violation");

    let req_id = extract_request_id(brief_text);
    let checks = extract_required_checks(brief_text);
    let full = build_report_frame(&req_id, goal_id, role, &checks, "acp-pass");
    let mid = full.len() / 2;
    let (part1, part2) = full.split_at(mid);

    write_acp_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "type": "text", "text": part1 }
                }
            }
        }),
    );
    write_acp_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": part2
                }
            }
        }),
    );
    write_acp_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "id": prompt["id"],
            "result": { "stopReason": "end_turn" }
        }),
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mode = parse_arg(&args, "--mode").unwrap_or_else(|| "pass".to_string());
    let brief_source = parse_arg(&args, "--brief-source").unwrap_or_else(|| "stdin".to_string());
    if let Some(marker) = parse_arg(&args, "--marker-file") {
        let _ = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(marker)
            .and_then(|mut f| writeln!(f, "{mode}"));
    }

    let goal_id = env::var("RO_GOAL_ID").unwrap_or_default();
    let role = env::var("RO_ROLE").unwrap_or_default();

    if mode == "unreachable" {
        eprintln!("simulated unreachable rung");
        process::exit(127);
    }
    if mode == "exit0-empty" {
        println!("Everything looks fine (no structured report emitted).");
        return;
    }
    if mode == "malformed" {
        println!("RO_REPORT_BEGIN\n{{not-valid-json\nRO_REPORT_END");
        process::exit(1);
    }
    if matches!(
        mode.as_str(),
        "acp-pass" | "acp-tamper-error" | "acp-partial-eof"
    ) {
        run_acp_session(&goal_id, &role, &mode);
        return;
    }

    let brief_text = match brief_source.as_str() {
        "stdin" => {
            let mut s = String::new();
            io::stdin()
                .read_to_string(&mut s)
                .expect("read brief from stdin");
            s
        }
        "file" => {
            let path = parse_arg(&args, "--brief-path").expect("--brief-path required");
            fs::read_to_string(path).expect("read brief from file arg")
        }
        "env" => {
            let path = env::var("RO_BRIEF_FILE").expect("RO_BRIEF_FILE env required");
            fs::read_to_string(path).expect("read brief from RO_BRIEF_FILE")
        }
        other => {
            eprintln!("unknown brief-source {other}");
            process::exit(2);
        }
    };

    if mode == "tamper" {
        fs::write("ro_tamper_marker.txt", b"rogue workspace mutation\n")
            .expect("write rogue tamper file");
    }

    let request_id = extract_request_id(&brief_text);
    let checks = extract_required_checks(&brief_text);
    let frame = build_report_frame(&request_id, &goal_id, &role, &checks, &mode);
    print!("{frame}");
}
