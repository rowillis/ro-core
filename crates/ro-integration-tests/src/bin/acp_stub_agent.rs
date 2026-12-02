//! Zero-Node stub ACP v1 stdio agent used by `parity_32_1_3` to test `ro run` end-to-end.

use std::io::{self, BufRead, BufReader, Write};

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
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();

    // 1. initialize (protocolVersion == 1)
    let init = read_frame(&mut reader);
    assert_eq!(init["method"], "initialize");
    assert_eq!(init["params"]["protocolVersion"], 1);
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
            "result": { "sessionId": "sess-acp-stub-001" }
        }),
    );

    // 3. session/prompt
    let prompt = read_frame(&mut reader);
    assert_eq!(prompt["method"], "session/prompt");
    assert_eq!(prompt["params"]["sessionId"], "sess-acp-stub-001");

    let cases = [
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
                "observedPermissions": observed
            }
        }),
    );
}
