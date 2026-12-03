//! Zero-Node stub ACP v1 stdio agent used by `parity_32_1_3` to test `ro run` end-to-end.

use std::io::{self, BufRead, BufReader, Read, Write};

use serde_json::{json, Value};

fn read_frame(reader: &mut BufReader<io::StdinLock<'_>>) -> Value {
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader.read_line(&mut line).expect("read stdin frame");
        assert!(bytes > 0, "unexpected EOF waiting for client ACP frame");
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        return serde_json::from_str(trimmed).expect("valid JSON-RPC frame from ro");
    }
}

fn write_frame(stdout: &mut io::StdoutLock<'_>, frame: &Value) {
    let encoded = serde_json::to_string(frame).expect("encode JSON-RPC frame");
    writeln!(stdout, "{encoded}").expect("write stdout frame");
    stdout.flush().expect("flush stdout frame");
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--echo-args") {
        let args: Vec<String> = std::env::args().collect();
        print!("{}", serde_json::to_string(&args).expect("encode argv"));
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("--echo-stdin") {
        let mut buf = String::new();
        io::stdin()
            .read_to_string(&mut buf)
            .expect("read stdin brief");
        print!("{buf}");
        return;
    }
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();

    // 1. initialize (protocolVersion == 1)
    let init = read_frame(&mut reader);
    assert_eq!(init["method"], "initialize");
    assert_eq!(init["params"]["protocolVersion"], 1);
    let init_fs_caps = init["params"]["clientCapabilities"]["fs"].clone();
    write_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "id": init["id"],
            "result": {
                "protocolVersion": 1,
                "agentInfo": { "name": "ro-acp-stub", "version": "1.0" }
            }
        }),
    );

    // 2. session/new
    let sess = read_frame(&mut reader);
    assert_eq!(sess["method"], "session/new");
    write_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "id": sess["id"],
            "result": {
                "sessionId": "sess-acp-stub-001",
                "configOptions": [
                    { "id": "model", "category": "model" },
                    { "id": "reasoning_effort", "category": "thought_level" },
                    { "id": "mode", "category": "mode", "options": [{ "value": "ask" }, { "value": "auto" }] }
                ]
            }
        }),
    );

    // 2b. Accept 0+ session/set_config_option frames before session/prompt
    let mut config_updates = Vec::new();
    let prompt = loop {
        let frame = read_frame(&mut reader);
        if frame["method"] == "session/set_config_option" {
            assert_eq!(frame["params"]["sessionId"], "sess-acp-stub-001");
            if frame["params"]["configId"] == "mode" && frame["params"]["value"] == "plan" {
                write_frame(
                    &mut writer,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": frame["id"],
                        "error": {
                            "code": -32602,
                            "message": "unadvertised mode option: plan"
                        }
                    }),
                );
                return;
            }
            config_updates.push(json!({
                "configId": frame["params"]["configId"],
                "value": frame["params"]["value"],
            }));
            write_frame(
                &mut writer,
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "update": {
                            "sessionUpdate": "config_option_update",
                            "configId": frame["params"]["configId"]
                        }
                    }
                }),
            );
            write_frame(
                &mut writer,
                &json!({
                    "jsonrpc": "2.0",
                    "id": frame["id"],
                    "result": {}
                }),
            );
            continue;
        }
        break frame;
    };
    assert_eq!(prompt["method"], "session/prompt");
    assert_eq!(prompt["params"]["sessionId"], "sess-acp-stub-001");
    let brief_text = prompt["params"]["prompt"][0]["text"]
        .as_str()
        .unwrap_or("")
        .to_string();

    if brief_text.contains("EMIT_LARGE_STDERR") {
        let mut stderr = io::stderr().lock();
        let blob = "E".repeat(131_072);
        writeln!(stderr, "{blob}").expect("write >128KiB stderr");
        stderr.flush().expect("flush large stderr");
    }

    if brief_text.contains("COLLIDE_FS_REQUEST_ID") {
        write_frame(
            &mut writer,
            &json!({
                "jsonrpc": "2.0",
                "id": prompt["id"],
                "method": "fs/read_text_file",
                "params": {
                    "sessionId": "sess-acp-stub-001",
                    "path": "Cargo.toml"
                }
            }),
        );
        let mut line = String::new();
        let _ = reader.read_line(&mut line);
        return;
    }

    let mut cases = vec![
        (101, json!({ "kind": "tool", "toolName": "read_file" })),
        (102, json!({ "kind": "tool", "toolName": "write_file" })),
        (103, json!({ "kind": "command", "command": "git status" })),
        (104, json!({ "kind": "command", "command": "git status && rm -rf /" })),
        (105, json!({ "kind": "command", "command": "node -e '1+1'" })),
        (106, json!({ "kind": "command", "command": "rg --pre evil foo" })),
        (107, json!({ "kind": "command", "command": "git diff --output=pwn" })),
        (108, json!({ "kind": "command", "command": "git log --output=pwn" })),
        (109, json!({ "kind": "unknown_kind" })),
    ];
    if brief_text.contains("VERIFY_STANDARD_TOOLCALL") {
        cases.push((
            110,
            json!({
                "toolCall": {
                    "toolCallId": "tc-std-exec",
                    "kind": "execute",
                    "rawInput": { "command": "git", "args": ["status", "--short"] }
                },
                "options": [
                    { "optionId": "std-allow", "kind": "allow_once" },
                    { "optionId": "std-reject", "kind": "reject_once" }
                ]
            }),
        ));
    }

    let mut observed = Vec::with_capacity(cases.len());
    for (req_id, params) in cases {
        write_frame(
            &mut writer,
            &json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "session/request_permission",
                "params": params
            }),
        );
        let client_resp = read_frame(&mut reader);
        assert_eq!(client_resp["id"], req_id);
        observed.push(json!({
            "id": req_id,
            "optionId": client_resp["result"]["outcome"]["optionId"],
            "errorCode": client_resp["result"]["errorCode"],
        }));
    }

    write_frame(
        &mut writer,
        &json!({
            "jsonrpc": "2.0",
            "id": prompt["id"],
            "result": {
                "stopReason": "end_turn",
                "observedPermissions": observed,
                "observedConfigUpdates": config_updates,
                "observedClientFsCapabilities": init_fs_caps,
                "receivedBrief": brief_text,
            }
        }),
    );
    if prompt["params"]["prompt"][0]["text"]
        .as_str()
        .is_some_and(|s| s.contains("FORCE_NONZERO_EXIT"))
    {
        std::process::exit(7);
    }
}
