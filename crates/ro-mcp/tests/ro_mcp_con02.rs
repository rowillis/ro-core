//! `CON-02` capability-scoped MCP server tests covering SC-0001, SC-0002, and SC-0003.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::OnceLock;

use ro_authority::keystore::{
    generate_nonce, sign_authority_policy, sign_person_token, EncryptedFileKeyStore, KeyStore,
};
use ro_authority::trust_root::read_approval_receipts;
use ro_authority::tty::{InteractiveConfirmationReader, TtyPromptRequest};
use ro_authority::verifier::{ApprovalSubmission, AuthorityVerifier};
use ro_core::clock::Clock;
use ro_core::engine::{CreateGoalInput, RoEngine};
use ro_core::types::RepoCapabilities;
use ro_mcp::McpServer;
use ro_store::store::RoStore;
use serde_json::{json, Value};
use suite_contracts::approval::{ApprovalProof, AuthorityPolicy, SoDMode};
use suite_contracts::mcp::{McpCapabilityManifest, McpToolCapability, StagedMutationEnvelope};
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind};
use suite_contracts::CONTRACT_SCHEMA_VERSION;
use tempfile::TempDir;

struct TestFixedClock(u64);

impl Clock for TestFixedClock {
    fn now_unix_secs(&self) -> u64 {
        self.0
    }
}

struct StagedRoMcpBin {
    _dir: TempDir,
    path: PathBuf,
}

static STAGED_RO_MCP_BIN: OnceLock<StagedRoMcpBin> = OnceLock::new();

fn is_etxtbsy(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::ExecutableFileBusy
        || (cfg!(unix) && err.raw_os_error() == Some(26))
}

fn retry_etxtbsy_with_delay<T, F>(
    mut op: F,
    max_attempts: usize,
    backoff: std::time::Duration,
    label: &str,
) -> T
where
    F: FnMut() -> std::io::Result<T>,
{
    assert!(max_attempts > 0, "max_attempts must be positive");
    for attempt in 0..max_attempts {
        match op() {
            Ok(val) => return val,
            Err(err) if is_etxtbsy(&err) && attempt + 1 < max_attempts => {
                if !backoff.is_zero() {
                    std::thread::sleep(backoff);
                }
            }
            Err(err) => panic!("{label}: {err:?}"),
        }
    }
    unreachable!("loop returns or panics by attempt max_attempts - 1");
}

fn output_with_etxtbsy_retry(cmd: &mut Command, label: &str) -> Output {
    retry_etxtbsy_with_delay(|| cmd.output(), 40, std::time::Duration::from_millis(10), label)
}

fn spawn_with_etxtbsy_retry(cmd: &mut Command, label: &str) -> Child {
    retry_etxtbsy_with_delay(|| cmd.spawn(), 40, std::time::Duration::from_millis(10), label)
}

fn staged_ro_mcp_bin(_home: &Path) -> PathBuf {
    STAGED_RO_MCP_BIN
        .get_or_init(|| {
            let dir = TempDir::new().expect("tempdir for staged ro-mcp binary");
            let dest = dir.path().join(if cfg!(windows) {
                ".test-bin-ro-mcp.exe"
            } else {
                ".test-bin-ro-mcp"
            });

            let src = env!("CARGO_BIN_EXE_ro-mcp");
            let mut bytes = Vec::new();
            let mut last_err = None;
            for _ in 0..60 {
                match fs::read(src) {
                    Ok(data) if data.len() > 1024 => {
                        bytes = data;
                        break;
                    }
                    Ok(_) => {
                        last_err = Some(std::io::Error::new(
                            std::io::ErrorKind::Other,
                            "empty or truncated ro-mcp binary during read",
                        ));
                    }
                    Err(err)
                        if matches!(
                            err.kind(),
                            std::io::ErrorKind::NotFound
                                | std::io::ErrorKind::PermissionDenied
                                | std::io::ErrorKind::WouldBlock
                                | std::io::ErrorKind::Interrupted
                                | std::io::ErrorKind::Other
                        ) =>
                    {
                        last_err = Some(err);
                    }
                    Err(err) => panic!("read compiled ro-mcp binary {src}: {err}"),
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            if bytes.is_empty() {
                panic!(
                    "read compiled ro-mcp binary {src} after retries: {:?}",
                    last_err
                );
            }

            let tmp = dir.path().join(if cfg!(windows) {
                ".test-bin-ro-mcp.tmp.exe"
            } else {
                ".test-bin-ro-mcp.tmp"
            });
            fs::write(&tmp, &bytes).expect("write staged ro-mcp binary");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755))
                    .expect("chmod staged ro-mcp binary");
            }
            fs::rename(&tmp, &dest).expect("rename staged ro-mcp binary");
            StagedRoMcpBin {
                _dir: dir,
                path: dest,
            }
        })
        .path
        .clone()
}

fn setup_repo(clock: &dyn Clock) -> (TempDir, TempDir, String) {
    let ws = TempDir::new().expect("temp workspace");
    let home = TempDir::new().expect("temp home");
    let tty = ApprovingTtyReader;
    let engine = RoEngine::init(
        ws.path(),
        "mcp-test-repo",
        Some("repo-mcptest001".to_string()),
        RepoCapabilities::default(),
        clock,
    )
    .expect("init repo")
    .with_tty_reader(&tty);

    // Seed an area, confirmed outcome, and active goal so read & staged-mutation tools have real state.
    engine
        .area_add("AREA-mcp", "MCP Area", "MCP tests")
        .expect("area_add");
    engine
        .outcome_add(
            "OUT-mcp",
            "MCP stays workspace jailed",
            Some("AREA-mcp".to_string()),
            vec!["Zero out-of-workspace reads".to_string()],
        )
        .expect("outcome_add");
    engine
        .outcome_confirm(
            "OUT-mcp",
            "tester",
            home.path(),
            ApprovalSubmission::InteractiveTty {
                approver_id: "human-approver".to_string(),
            },
        )
        .expect("outcome_confirm");
    engine
        .goal_create(CreateGoalInput {
            goal_id: "GOAL-mcp-1".to_string(),
            title: "Verify MCP server".to_string(),
            outcome_id: "OUT-mcp".to_string(),
            provenance: GoalProvenance {
                kind: GoalProvenanceKind::TrackedUnplanned,
                deliverable_ref: None,
                tracker_ref: Some("TICKET-1".to_string()),
                accountable_owner: "tester".to_string(),
                break_glass_reason: None,
                reconciliation_ref: None,
            },
            handoff: None,
            criteria: vec!["Allowlist enforced".to_string()],
            constraints: vec!["CON-02".to_string()],
            actor: "tester".to_string(),
        })
        .expect("goal_create");

    fs::create_dir_all(ws.path().join("src")).expect("mkdir src");
    fs::write(
        ws.path().join("src").join("sample.rs"),
        "// sample workspace file\npub fn hello() -> &'static str { \"ok\" }\n",
    )
    .expect("write sample.rs");

    (ws, home, "repo-mcptest001".to_string())
}

fn enable_regulated_mode(
    ws: &Path,
    home: &Path,
    repo_id: &str,
    clock: &dyn Clock,
) -> EncryptedFileKeyStore {
    let store = RoStore::open(ws).expect("open store");
    let verifier = AuthorityVerifier::from_home_dir(&store, repo_id, home, clock).expect("verifier");

    let ks_dir = home.join(".config").join("ro").join("keys");
    let ks = EncryptedFileKeyStore::new(&ks_dir, "test-passphrase");
    let human_pub = ks.generate_key("human-approver").expect("human key");
    let agent_pub = ks.generate_key("mcp-agent").expect("agent key");

    let mut trusted_approver_keys = BTreeMap::new();
    trusted_approver_keys.insert("human-approver".to_string(), human_pub);
    trusted_approver_keys.insert("mcp-agent".to_string(), agent_pub);

    let mut policy = AuthorityPolicy {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        repo_id: repo_id.to_string(),
        sod_mode: SoDMode::Regulated,
        trusted_approver_keys,
        trusted_suite_issuer_keys: BTreeMap::new(),
        four_eyes_roles: BTreeMap::new(),
        policy_signature_hex: String::new(),
    };
    sign_authority_policy(&ks, "human-approver", &mut policy).expect("sign policy");

    verifier
        .enable_regulated(&policy, true)
        .expect("enable regulated");

    ks
}

fn rpc_call_tool(server: &mut McpServer<'_>, id: u64, name: &str, arguments: Value) -> Value {
    server
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": name,
                "arguments": arguments
            }
        }))
        .expect("JSON-RPC response")
}

fn error_code(resp: &Value) -> &str {
    resp["error"]["data"]["code"]
        .as_str()
        .expect("expected error.data.code string")
}

#[test]
fn sc0001_static_allowlist_rejects_unlisted_and_shell_tools() {
    let clock = TestFixedClock(1_796_220_000);
    let (ws, home, _) = setup_repo(&clock);
    let mut server = McpServer::new(ws.path(), home.path(), &clock).expect("server");

    // initialize & tools/list expose a valid static manifest with zero shell tools
    let init_resp = server
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {}
        }))
        .expect("init response");
    assert!(init_resp.get("result").is_some(), "init ok: {init_resp}");

    let list_resp = server
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {}
        }))
        .expect("list response");
    let manifest: McpCapabilityManifest =
        serde_json::from_value(list_resp["result"]["manifest"].clone()).expect("manifest");
    manifest.validate().expect("manifest must be valid");
    assert!(
        !manifest.tools.is_empty(),
        "allowlist must expose static tools"
    );
    assert!(
        manifest
            .tools
            .iter()
            .any(|t| t.capability == McpToolCapability::ReadOnly),
        "must have ReadOnly tools"
    );
    assert!(
        manifest
            .tools
            .iter()
            .any(|t| t.capability == McpToolCapability::StagedMutation),
        "must have StagedMutation tools"
    );

    // Every unlisted or shell-like tool name must be rejected with tool_not_allowlisted
    for forbidden in [
        "shell",
        "bash",
        "sh",
        "exec",
        "run_command",
        "cmd",
        "powershell",
        "ro_exec",
        "eval",
        "unlisted_custom_tool",
    ] {
        let resp = rpc_call_tool(&mut server, 10, forbidden, json!({}));
        assert_eq!(
            error_code(&resp),
            "tool_not_allowlisted",
            "tool {forbidden} must be rejected: {resp}"
        );
    }

    // Unrecognized JSON-RPC method fails closed without inferring meaning
    let unknown_method = server
        .handle_json_rpc(&json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "unknown/method",
            "params": {}
        }))
        .expect("unknown method resp");
    assert!(unknown_method.get("error").is_some());
}

#[test]
fn sc0001_rejects_unpinned_certification_config_overrides() {
    let clock = TestFixedClock(1_796_220_000);
    let (ws, home, _) = setup_repo(&clock);
    let mut server = McpServer::new(ws.path(), home.path(), &clock).expect("server");

    // Passing certification_config or --certification-config in arguments must fail with unpinned_config_path_forbidden
    let cases = [
        json!({ "certification_config": "/tmp/evil.json" }),
        json!({ "--certification-config": "/tmp/evil.json" }),
        json!({ "config_path": "../other/cert.json" }),
        json!({ "goal_id": "--certification-config=/tmp/evil.json" }),
        json!({ "nested": { "certification-config": "/tmp/evil.json" } }),
    ];

    for (idx, args) in cases.iter().enumerate() {
        let resp = rpc_call_tool(&mut server, 20 + idx as u64, "ro_status", args.clone());
        assert_eq!(
            error_code(&resp),
            "unpinned_config_path_forbidden",
            "case {idx} must be rejected: {resp}"
        );
    }
}

#[test]
fn sc0001_rejects_traversal_and_out_of_workspace_symlinks() {
    let clock = TestFixedClock(1_796_220_000);
    let (ws, home, _) = setup_repo(&clock);
    let outside = TempDir::new().expect("outside dir");
    let secret_file = outside.path().join("secret.txt");
    fs::write(&secret_file, "TOP_SECRET_OUTSIDE").expect("write outside");

    // Create symlink inside workspace pointing outside
    fn create_file_symlink(src: &Path, dst: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(src, dst).expect("create symlink");
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(src, dst).expect("create symlink");
    }
    create_file_symlink(&secret_file, &ws.path().join("escape_link.txt"));

    let mut server = McpServer::new(ws.path(), home.path(), &clock).expect("server");

    let traversal_paths = [
        "../secret.txt",
        "src/../../secret.txt",
        "/etc/passwd",
        "~/secret.txt",
        "escape_link.txt",
    ];
    for (idx, bad_path) in traversal_paths.iter().enumerate() {
        let resp = rpc_call_tool(
            &mut server,
            30 + idx as u64,
            "ro_workspace_read",
            json!({ "path": bad_path }),
        );
        assert_eq!(
            error_code(&resp),
            "path_outside_workspace",
            "path {bad_path:?} must be rejected: {resp}"
        );
    }

    // Also rejected in mutating tool paths (ro_work_add)
    let bad_work = rpc_call_tool(
        &mut server,
        40,
        "ro_work_add",
        json!({
            "goal_id": "GOAL-mcp-1",
            "title": "Escape attempt",
            "capability": "implement",
            "paths": ["../escape.rs"],
            "actor": "mcp-agent"
        }),
    );
    assert_eq!(error_code(&bad_work), "path_outside_workspace");

    // Traversal `behavior_id` in `ro_behavior_add` must fail closed with `path_outside_workspace`
    // without ever reading an existing outside file.
    fs::create_dir_all(ws.path().join("src")).expect("mkdir src");
    fs::write(ws.path().join("src").join("sample.rs"), "pub fn ok() {}\n").expect("write sample");
    let bad_beh_traversal = rpc_call_tool(
        &mut server,
        41,
        "ro_behavior_add",
        json!({
            "behavior_id": "../../../secret",
            "outcome_id": "OUT-mcp",
            "statement": "s",
            "applies_to": ["src/sample.rs"],
            "actor": "mcp-agent"
        }),
    );
    assert_eq!(
        error_code(&bad_beh_traversal),
        "path_outside_workspace",
        "behavior_id traversal must fail closed: {bad_beh_traversal}"
    );

    // Out-of-workspace symlink at `.ro/behaviors/escape.json` must fail closed with
    // `path_outside_workspace` (never leaking external SHA-256 in before_digest).
    fs::create_dir_all(ws.path().join(".ro").join("behaviors")).expect("mkdir .ro/behaviors");
    create_file_symlink(
        &secret_file,
        &ws.path().join(".ro").join("behaviors").join("escape.json"),
    );
    let bad_beh_symlink = rpc_call_tool(
        &mut server,
        42,
        "ro_behavior_add",
        json!({
            "behavior_id": "escape",
            "outcome_id": "OUT-mcp",
            "statement": "s",
            "applies_to": ["src/sample.rs"],
            "actor": "mcp-agent"
        }),
    );
    assert_eq!(
        error_code(&bad_beh_symlink),
        "path_outside_workspace",
        "symlinked behavior target must fail closed: {bad_beh_symlink}"
    );

    // Sibling staged mutation tools must also fail closed when `.ro/goals/<goal>/detail.json` is
    // replaced with an out-of-workspace symlink.
    let detail_path = ws
        .path()
        .join(".ro")
        .join("goals")
        .join("GOAL-mcp-1")
        .join("detail.json");
    fs::remove_file(&detail_path).expect("remove regular detail.json");
    create_file_symlink(&secret_file, &detail_path);
    for (idx, (tool, args)) in [
        (
            "ro_work_add",
            json!({
                "goal_id": "GOAL-mcp-1",
                "title": "t",
                "capability": "implement",
                "paths": ["src/sample.rs"],
                "actor": "mcp-agent"
            }),
        ),
        (
            "ro_work_done",
            json!({
                "goal_id": "GOAL-mcp-1",
                "node_id": "WORK-0001",
                "changed_paths": ["src/sample.rs"],
                "claim": "done",
                "actor": "mcp-agent"
            }),
        ),
        (
            "ro_goal_propose_amend",
            json!({
                "goal_id": "GOAL-mcp-1",
                "question": "q?",
                "options": ["a", "b"],
                "actor": "mcp-agent"
            }),
        ),
        (
            "ro_finding_add",
            json!({
                "goal_id": "GOAL-mcp-1",
                "summary": "s",
                "why": "w",
                "blocking": false,
                "actor": "mcp-agent"
            }),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let resp = rpc_call_tool(&mut server, 50 + idx as u64, tool, args);
        assert_eq!(
            error_code(&resp),
            "path_outside_workspace",
            "symlinked detail.json on {tool} must fail closed: {resp}"
        );
    }
}

#[test]
fn sc0002_read_tools_return_workspace_json_directly_and_mutations_require_staged_con01_confirm() {
    let clock = TestFixedClock(1_796_220_000);
    let (ws, home, repo_id) = setup_repo(&clock);
    let ks = enable_regulated_mode(ws.path(), home.path(), &repo_id, &clock);

    let mut server = McpServer::new(ws.path(), home.path(), &clock).expect("server");

    // 1. Read tools return workspace-scoped JSON directly
    let status_resp = rpc_call_tool(&mut server, 1, "ro_status", json!({ "goal_id": "GOAL-mcp-1" }));
    assert!(status_resp.get("error").is_none(), "ro_status failed: {status_resp}");
    assert_eq!(status_resp["result"]["data"]["repo_id"], "repo-mcptest001");

    let read_resp = rpc_call_tool(
        &mut server,
        2,
        "ro_workspace_read",
        json!({ "path": "src/sample.rs" }),
    );
    assert!(read_resp.get("error").is_none(), "ro_workspace_read failed: {read_resp}");
    assert!(
        read_resp["result"]["data"]["content"]
            .as_str()
            .unwrap_or("")
            .contains("pub fn hello"),
        "expected sample.rs content"
    );

    // 2. Mutating tool returns ONLY a staged diff preview + action_digest; .ro/ is NOT mutated yet
    let before_goal = RoEngine::open(ws.path(), &clock)
        .expect("open")
        .goal_get("GOAL-mcp-1")
        .expect("goal_get");
    let before_work_count = before_goal.detail.work_items.len();

    let stage_resp = rpc_call_tool(
        &mut server,
        3,
        "ro_work_add",
        json!({
            "goal_id": "GOAL-mcp-1",
            "title": "Add staged MCP work item",
            "capability": "implement",
            "paths": ["src/sample.rs"],
            "actor": "mcp-agent"
        }),
    );
    assert!(stage_resp.get("error").is_none(), "stage failed: {stage_resp}");
    assert_eq!(stage_resp["result"]["staged"], json!(true));
    assert_eq!(stage_resp["result"]["committed"], json!(false));

    let envelope: StagedMutationEnvelope =
        serde_json::from_value(stage_resp["result"]["envelope"].clone()).expect("envelope");
    envelope.validate().expect("valid StagedMutationEnvelope");
    assert_eq!(envelope.tool, "ro_work_add");
    assert_eq!(envelope.actor, "mcp-agent");
    assert!(envelope.action_digest.starts_with("sha256:"));
    assert!(!envelope.changes.is_empty());

    // Confirm .ro/ has NOT been mutated yet
    let after_stage_goal = RoEngine::open(ws.path(), &clock)
        .expect("open")
        .goal_get("GOAL-mcp-1")
        .expect("goal_get");
    assert_eq!(
        after_stage_goal.detail.work_items.len(),
        before_work_count,
        "staging must not mutate .ro/"
    );

    // 3. Attempting to confirm with self-approval (approved_by == actor) is rejected with approval_self_forbidden
    let self_token = sign_person_token(
        &ks,
        "mcp-agent",
        "mcp-agent",
        "approver",
        &envelope.action_digest,
        clock.now_unix_secs(),
        clock.now_unix_secs() + 300,
        generate_nonce(),
    )
    .expect("sign self token");
    let self_confirm = rpc_call_tool(
        &mut server,
        4,
        "ro_stage_confirm",
        json!({
            "stage_id": envelope.stage_id,
            "action_digest": envelope.action_digest,
            "proof": ApprovalProof::PersonSigned(self_token)
        }),
    );
    assert_eq!(
        error_code(&self_confirm),
        "approval_self_forbidden",
        "self-approval must be rejected: {self_confirm}"
    );
    // Still unmutated!
    assert_eq!(
        RoEngine::open(ws.path(), &clock)
            .unwrap()
            .goal_get("GOAL-mcp-1")
            .unwrap()
            .detail
            .work_items
            .len(),
        before_work_count
    );

    // 4. Confirming with a distinct human approver's CON-01 Ed25519 proof commits to .ro/ and records ApprovalReceipt
    let human_token = sign_person_token(
        &ks,
        "human-approver",
        "human-approver",
        "approver",
        &envelope.action_digest,
        clock.now_unix_secs(),
        clock.now_unix_secs() + 300,
        generate_nonce(),
    )
    .expect("sign human token");
    let confirm_resp = rpc_call_tool(
        &mut server,
        5,
        "ro_stage_confirm",
        json!({
            "stage_id": envelope.stage_id,
            "action_digest": envelope.action_digest,
            "proof": ApprovalProof::PersonSigned(human_token)
        }),
    );
    assert!(
        confirm_resp.get("error").is_none(),
        "valid CON-01 confirm must succeed: {confirm_resp}"
    );
    assert_eq!(confirm_resp["result"]["committed"], json!(true));
    assert_eq!(
        confirm_resp["result"]["receipt"]["approver_id"],
        "human-approver"
    );
    assert_eq!(confirm_resp["result"]["receipt"]["actor"], "mcp-agent");

    let committed_goal = RoEngine::open(ws.path(), &clock)
        .expect("open")
        .goal_get("GOAL-mcp-1")
        .expect("goal_get");
    assert_eq!(
        committed_goal.detail.work_items.len(),
        before_work_count + 1,
        "mutation must be committed after CON-01 confirmation"
    );
    let receipts = read_approval_receipts(&ws.path().join(".ro")).expect("receipts");
    assert_eq!(receipts.len(), 2);
    assert_eq!(receipts.last().unwrap().action_digest, envelope.action_digest);
}

#[test]
fn sc0003_compiled_ro_mcp_binary_rejects_now_flag_and_synthetic_clock_fields() {
    let clock = TestFixedClock(1_796_220_000);
    let (ws, home, _) = setup_repo(&clock);

    let bin = staged_ro_mcp_bin(home.path());

    // 1. CLI --now flag must be refused by compiled non-test ro-mcp binary
    let mut flag_cmd = Command::new(&bin);
    flag_cmd
        .arg("--workspace")
        .arg(ws.path())
        .arg("--now")
        .arg("2026-01-01T00:00:00Z");
    let flag_out = output_with_etxtbsy_retry(&mut flag_cmd, "spawn ro-mcp --now");
    assert!(!flag_out.status.success(), "--now must fail");
    let flag_err = format!(
        "{}{}",
        String::from_utf8_lossy(&flag_out.stdout),
        String::from_utf8_lossy(&flag_out.stderr)
    );
    assert!(
        flag_err.contains("test_clock_unavailable_in_release_build"),
        "expected test_clock_unavailable_in_release_build, got: {flag_err}"
    );

    // 2. Compiled non-test ro-mcp binary over stdio must reject synthetic now/clock fields in JSON-RPC
    let mut stdio_cmd = Command::new(&bin);
    stdio_cmd
        .arg("--workspace")
        .arg(ws.path())
        .arg("--home")
        .arg(home.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = spawn_with_etxtbsy_retry(&mut stdio_cmd, "spawn ro-mcp stdio");

    {
        let stdin = child.stdin.as_mut().expect("stdin");
        let req1 = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "ro_status",
                "arguments": { "now": "2026-01-01T00:00:00Z" }
            }
        });
        let req2 = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "ro_status",
                "arguments": { "clock": 1700000000 }
            }
        });
        writeln!(stdin, "{req1}").expect("write req1");
        writeln!(stdin, "{req2}").expect("write req2");
    }

    let output = child.wait_with_output().expect("wait ro-mcp");
    assert!(
        output.status.success(),
        "ro-mcp stdio should exit cleanly on EOF: stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    let lines: Vec<Value> = stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid JSON-RPC line"))
        .collect();
    assert_eq!(lines.len(), 2, "expected 2 JSON-RPC responses: {stdout}");
    assert_eq!(
        error_code(&lines[0]),
        "test_clock_unavailable_in_release_build"
    );
    assert_eq!(
        error_code(&lines[1]),
        "test_clock_unavailable_in_release_build"
    );

    // 3. Compiled non-test ro-mcp binary rejects --certification-config with unpinned_config_path_forbidden
    let mut cfg_cmd = Command::new(&bin);
    cfg_cmd
        .arg("--workspace")
        .arg(ws.path())
        .arg("--certification-config")
        .arg("/tmp/evil-cert.json");
    let cfg_out = output_with_etxtbsy_retry(&mut cfg_cmd, "spawn ro-mcp --certification-config");
    assert!(!cfg_out.status.success(), "--certification-config must fail");
    let cfg_err = format!(
        "{}{}",
        String::from_utf8_lossy(&cfg_out.stdout),
        String::from_utf8_lossy(&cfg_out.stderr)
    );
    assert!(
        cfg_err.contains("unpinned_config_path_forbidden"),
        "expected unpinned_config_path_forbidden, got: {cfg_err}"
    );

    // 4. Compiled non-test ro-mcp --manifest outputs a valid McpCapabilityManifest
    let mut man_cmd = Command::new(&bin);
    man_cmd.arg("--manifest");
    let man_out = output_with_etxtbsy_retry(&mut man_cmd, "spawn ro-mcp --manifest");
    assert!(man_out.status.success(), "--manifest must succeed");
    let manifest: McpCapabilityManifest =
        serde_json::from_slice(&man_out.stdout).expect("parse manifest JSON");
    manifest.validate().expect("manifest valid");
}

struct ApprovingTtyReader;

impl InteractiveConfirmationReader for ApprovingTtyReader {
    fn confirm(
        &self,
        request: &TtyPromptRequest<'_>,
        now_unix_secs: u64,
    ) -> Result<ApprovalProof, ro_authority::error::AuthorityError> {
        Ok(ApprovalProof::TtyInteractiveAck {
            approver_id: request.approver_id.to_string(),
            ack_at: now_unix_secs,
        })
    }
}

#[test]
fn sc0002_staged_mutation_edge_cases_digest_mismatch_replay_expiry_solo_tty_and_all_tools() {
    let clock = TestFixedClock(1_796_220_000);
    let (ws, home, _) = setup_repo(&clock);
    let tty = ApprovingTtyReader;
    let mut server = McpServer::new(ws.path(), home.path(), &clock)
        .expect("server")
        .with_tty_reader(&tty);

    // Exercise all remaining ReadOnly tools
    for (id, tool, args) in [
        (100, "ro_next", json!({ "goal_id": "GOAL-mcp-1" })),
        (101, "ro_repo_info", json!({})),
        (102, "ro_goal_list", json!({})),
        (103, "ro_goal_get", json!({ "goal_id": "GOAL-mcp-1" })),
        (104, "ro_behavior_list", json!({ "applies_to": "src/sample.rs" })),
        (105, "ro_audit", json!({ "goal_id": "GOAL-mcp-1" })),
        (106, "ro_surfaces_check", json!({})),
    ] {
        let resp = rpc_call_tool(&mut server, id, tool, args);
        assert!(resp.get("error").is_none(), "{tool} failed: {resp}");
        assert_eq!(resp["result"]["capability"], "read_only");
    }

    // Unrecognized argument key fails closed (rule 17)
    let unknown_arg = rpc_call_tool(&mut server, 107, "ro_status", json!({ "bogus_key": 123 }));
    assert_eq!(error_code(&unknown_arg), "invalid_params");

    // Stage a finding mutation in Solo mode
    let stage = rpc_call_tool(
        &mut server,
        110,
        "ro_finding_add",
        json!({
            "goal_id": "GOAL-mcp-1",
            "summary": "Check staged finding",
            "why": "Verifies CON-01 gating on finding_add",
            "blocking": false,
            "actor": "mcp-agent"
        }),
    );
    assert!(stage.get("error").is_none(), "stage finding failed: {stage}");
    let env: StagedMutationEnvelope =
        serde_json::from_value(stage["result"]["envelope"].clone()).expect("envelope");

    // Missing proof fails with approval_out_of_band_required
    let no_proof = rpc_call_tool(
        &mut server,
        111,
        "ro_stage_confirm",
        json!({
            "stage_id": env.stage_id,
            "action_digest": env.action_digest
        }),
    );
    assert_eq!(error_code(&no_proof), "approval_out_of_band_required");

    // Wrong action_digest fails with stage_digest_mismatch
    let wrong_digest = rpc_call_tool(
        &mut server,
        112,
        "ro_stage_confirm",
        json!({
            "stage_id": env.stage_id,
            "action_digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
            "interactive_tty_approver_id": "solo-human"
        }),
    );
    assert_eq!(error_code(&wrong_digest), "stage_digest_mismatch");

    // Solo TTY confirmation with distinct approver commits
    let solo_ok = rpc_call_tool(
        &mut server,
        113,
        "ro_stage_confirm",
        json!({
            "stage_id": env.stage_id,
            "action_digest": env.action_digest,
            "interactive_tty_approver_id": "solo-human"
        }),
    );
    assert!(solo_ok.get("error").is_none(), "solo confirm failed: {solo_ok}");
    assert_eq!(solo_ok["result"]["committed"], json!(true));

    // Replaying the same stage_id fails with stage_not_found
    let replay = rpc_call_tool(
        &mut server,
        114,
        "ro_stage_confirm",
        json!({
            "stage_id": env.stage_id,
            "action_digest": env.action_digest,
            "interactive_tty_approver_id": "solo-human"
        }),
    );
    assert_eq!(error_code(&replay), "stage_not_found");

    // Stage behavior_add and goal_propose_amend and confirm both via Solo TTY
    let b_stage = rpc_call_tool(
        &mut server,
        115,
        "ro_behavior_add",
        json!({
            "behavior_id": "B-mcp001",
            "outcome_id": "OUT-mcp",
            "statement": "MCP rejects unlisted tools",
            "applies_to": ["src/sample.rs"],
            "actor": "mcp-agent"
        }),
    );
    let b_env: StagedMutationEnvelope =
        serde_json::from_value(b_stage["result"]["envelope"].clone()).expect("b_env");
    let b_ok = rpc_call_tool(
        &mut server,
        116,
        "ro_stage_confirm",
        json!({
            "stage_id": b_env.stage_id,
            "action_digest": b_env.action_digest,
            "interactive_tty_approver_id": "solo-human"
        }),
    );
    assert!(b_ok.get("error").is_none(), "behavior confirm failed: {b_ok}");

    let a_stage = rpc_call_tool(
        &mut server,
        117,
        "ro_goal_propose_amend",
        json!({
            "goal_id": "GOAL-mcp-1",
            "question": "Clarify MCP criterion?",
            "options": ["yes", "no"],
            "actor": "mcp-agent"
        }),
    );
    let a_env: StagedMutationEnvelope =
        serde_json::from_value(a_stage["result"]["envelope"].clone()).expect("a_env");
    let a_ok = rpc_call_tool(
        &mut server,
        118,
        "ro_stage_confirm",
        json!({
            "stage_id": a_env.stage_id,
            "action_digest": a_env.action_digest,
            "interactive_tty_approver_id": "solo-human"
        }),
    );
    assert!(a_ok.get("error").is_none(), "amend confirm failed: {a_ok}");
}

#[test]
fn slice2_mcp_finding_add_consequence_validation_and_ro_status_shape_preserved() {
    let clock = TestFixedClock(1_796_220_500);
    let (ws, home, _) = setup_repo(&clock);
    let tty = ApprovingTtyReader;
    let mut server = McpServer::new(ws.path(), home.path(), &clock)
        .expect("server")
        .with_tty_reader(&tty);

    // 1. ro_status JSON shape must NOT include before_you_accept
    let status_resp = rpc_call_tool(&mut server, 201, "ro_status", json!({ "goal_id": "GOAL-mcp-1" }));
    assert!(status_resp.get("error").is_none(), "ro_status failed: {status_resp}");
    assert!(
        status_resp["result"]["data"].get("before_you_accept").is_none(),
        "ro_status must remain unchanged without before_you_accept: {status_resp}"
    );
    assert!(
        status_resp["result"].get("before_you_accept").is_none(),
        "ro_status result must remain unchanged: {status_resp}"
    );

    // 2. Reject trimmed-empty and control-char consequence with invalid_params
    for bad_cons in ["   ", "line\nbreak", "cr\rbreak", "nul\0byte"] {
        let bad_resp = rpc_call_tool(
            &mut server,
            202,
            "ro_finding_add",
            json!({
                "goal_id": "GOAL-mcp-1",
                "summary": "Bad consequence",
                "why": "Validation test",
                "consequence": bad_cons,
                "blocking": false,
                "actor": "mcp-agent"
            }),
        );
        assert_eq!(error_code(&bad_resp), "invalid_params");
    }

    // 3. Stage ro_finding_add with consequence -> confirm -> verify persisted in .ro/
    let stage_resp = rpc_call_tool(
        &mut server,
        203,
        "ro_finding_add",
        json!({
            "goal_id": "GOAL-mcp-1",
            "summary": "Advisory backlog note",
            "why": "Deferred optimization",
            "consequence": "  Throughput stays capped at 50 ops/sec until batching lands  ",
            "blocking": false,
            "actor": "mcp-agent"
        }),
    );
    assert!(stage_resp.get("error").is_none(), "stage failed: {stage_resp}");
    let env: StagedMutationEnvelope =
        serde_json::from_value(stage_resp["result"]["envelope"].clone()).expect("envelope");

    let confirm_resp = rpc_call_tool(
        &mut server,
        204,
        "ro_stage_confirm",
        json!({
            "stage_id": env.stage_id,
            "action_digest": env.action_digest,
            "interactive_tty_approver_id": "solo-human"
        }),
    );
    assert!(
        confirm_resp.get("error").is_none(),
        "confirm failed: {confirm_resp}"
    );
    assert_eq!(confirm_resp["result"]["committed"], json!(true));

    let eng = RoEngine::open(ws.path(), &clock).expect("open engine");
    let detail = eng.goal_get("GOAL-mcp-1").expect("goal_get").detail;
    let saved = detail
        .findings
        .iter()
        .find(|f| f.title == "Advisory backlog note")
        .expect("saved finding");
    assert_eq!(
        saved.consequence.as_deref(),
        Some("Throughput stays capped at 50 ops/sec until batching lands")
    );
}

// verifies: B-01c55bde, B-4dbe8dfe, B-1c3cce70
#[test]
fn batch_2b_slice_2_mcp_finding_effort_and_goal_get_parity() {
    let clock = TestFixedClock(1_796_250_000);
    let (ws, home, _repo_id) = setup_repo(&clock);
    let tty = ApprovingTtyReader;
    let mut server = McpServer::new(ws.path(), home.path(), &clock)
        .expect("server")
        .with_tty_reader(&tty);

    // Static 15-tool allowlist remains intact.
    assert_eq!(ro_mcp::registry::static_capability_manifest().tools.len(), 15);

    // Unknown extra properties on ro_finding_add still return MCP invalid_params (-32602).
    let unknown_key = rpc_call_tool(
        &mut server,
        401,
        "ro_finding_add",
        json!({
            "goal_id": "GOAL-mcp-1",
            "summary": "Extra key test",
            "why": "Check reject_unknown_keys",
            "effort": "small",
            "unknown_extra": true,
            "blocking": false,
            "actor": "mcp-agent"
        }),
    );
    assert_eq!(unknown_key["error"]["code"], -32602);
    assert_eq!(error_code(&unknown_key), "invalid_params");

    // Invalid effort, empty scope_note, orphan scope_note, or non-string effort -> invalid_finding_effort.
    for bad_args in [
        json!({
            "goal_id": "GOAL-mcp-1", "summary": "Bad effort", "why": "Test",
            "effort": "massive", "blocking": false, "actor": "mcp-agent"
        }),
        json!({
            "goal_id": "GOAL-mcp-1", "summary": "Empty scope", "why": "Test",
            "effort": "small", "scope_note": "   ", "blocking": false, "actor": "mcp-agent"
        }),
        json!({
            "goal_id": "GOAL-mcp-1", "summary": "Orphan scope", "why": "Test",
            "scope_note": "1 file", "blocking": false, "actor": "mcp-agent"
        }),
        json!({
            "goal_id": "GOAL-mcp-1", "summary": "Non-string effort", "why": "Test",
            "effort": 42, "blocking": false, "actor": "mcp-agent"
        }),
    ] {
        let resp = rpc_call_tool(&mut server, 402, "ro_finding_add", bad_args);
        assert_eq!(error_code(&resp), "invalid_finding_effort", "{resp}");
    }

    // Valid effort + scope_note stages, commits, and is exposed on ro_goal_get detail.findings.
    let stage = rpc_call_tool(
        &mut server,
        403,
        "ro_finding_add",
        json!({
            "goal_id": "GOAL-mcp-1",
            "summary": "Estimated MCP finding",
            "why": "Verify effort_to_fix round-trip",
            "consequence": "Slows review triage",
            "effort": "small",
            "scope_note": "  1-2 files + unit test (~15 min)  ",
            "blocking": false,
            "actor": "mcp-agent"
        }),
    );
    assert!(stage.get("error").is_none(), "stage failed: {stage}");
    let env: StagedMutationEnvelope =
        serde_json::from_value(stage["result"]["envelope"].clone()).expect("envelope");
    let commit = rpc_call_tool(
        &mut server,
        404,
        "ro_stage_confirm",
        json!({
            "stage_id": env.stage_id,
            "action_digest": env.action_digest,
            "interactive_tty_approver_id": "solo-human"
        }),
    );
    assert!(commit.get("error").is_none(), "commit failed: {commit}");
    assert_eq!(
        commit["result"]["result"]["finding"]["effort_to_fix"],
        json!({ "effort": "small", "scope_note": "1-2 files + unit test (~15 min)" })
    );

    let goal_get = rpc_call_tool(&mut server, 405, "ro_goal_get", json!({ "goal_id": "GOAL-mcp-1" }));
    assert!(goal_get.get("error").is_none(), "ro_goal_get failed: {goal_get}");
    let findings = goal_get["result"]["data"]["detail"]["findings"]
        .as_array()
        .expect("detail.findings array");
    assert_eq!(findings.len(), 1);
    assert_eq!(
        findings[0]["effort_to_fix"],
        json!({ "effort": "small", "scope_note": "1-2 files + unit test (~15 min)" })
    );

    // ro_status shape remains unchanged (no before_you_accept).
    let status = rpc_call_tool(&mut server, 406, "ro_status", json!({ "goal_id": "GOAL-mcp-1" }));
    assert!(status.get("error").is_none());
    assert!(status["result"]["data"].get("before_you_accept").is_none());
}

// verifies: B-c85c32f6
#[test]
fn slice4_mcp_notifications_non_deadlock_solo_and_content_arrays() {
    let clock = TestFixedClock(1_796_220_600);
    let (ws, home, _) = setup_repo(&clock);
    // Real stdio server has NO tty_reader attached (`None`).
    let mut server = McpServer::new(ws.path(), home.path(), &clock).expect("server");

    // 1. Notifications without `id` (cancelled, progress, custom) must emit zero responses over stdio
    let stage = rpc_call_tool(
        &mut server,
        301,
        "ro_finding_add",
        json!({
            "goal_id": "GOAL-mcp-1",
            "summary": "Check MCP content array",
            "why": "Slice 4 MCP parity",
            "consequence": "No silent omission",
            "blocking": false,
            "actor": "mcp-agent"
        }),
    );
    assert!(stage.get("error").is_none(), "stage failed: {stage}");
    assert_eq!(stage["result"]["content"][0]["type"], "text");
    assert_eq!(stage["result"]["structuredContent"]["staged"], true);
    let env: StagedMutationEnvelope =
        serde_json::from_value(stage["result"]["envelope"].clone()).expect("envelope");

    let confirm_stage_req = json!({
        "jsonrpc": "2.0",
        "id": 302,
        "method": "tools/call",
        "params": {
            "name": "ro_stage_confirm",
            "arguments": {
                "stage_id": env.stage_id,
                "action_digest": env.action_digest,
                "interactive_tty_approver_id": "solo-human"
            }
        }
    });
    let status_req = json!({
        "jsonrpc": "2.0",
        "id": 303,
        "method": "tools/call",
        "params": {
            "name": "ro_status",
            "arguments": { "goal_id": "GOAL-mcp-1" }
        }
    });
    let stdin_payload = [
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string(),
        json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 999 } }).to_string(),
        json!({ "jsonrpc": "2.0", "method": "notifications/progress", "params": { "progress": 1 } }).to_string(),
        json!({ "jsonrpc": "2.0", "method": "notifications/custom_ping" }).to_string(),
        confirm_stage_req.to_string(),
        status_req.to_string(),
    ]
    .join("\n")
        + "\n";

    let mut out_buf = Vec::new();
    server
        .serve_stdio(std::io::Cursor::new(stdin_payload.as_bytes()), &mut out_buf)
        .expect("serve_stdio cleanly exits on EOF");
    let out_str = String::from_utf8(out_buf).expect("utf8 stdout");
    let frames: Vec<Value> = out_str
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid jsonrpc frame"))
        .collect();
    assert_eq!(
        frames.len(),
        2,
        "expected only 2 responses (for id 302 and 303) and zero responses for notifications: {frames:?}"
    );
    assert_eq!(frames[0]["id"], 302);
    assert_eq!(
        frames[0]["error"]["data"]["code"],
        "approval_out_of_band_required"
    );
    assert_eq!(frames[1]["id"], 303);
    assert!(frames[1].get("error").is_none(), "ro_status failed: {:?}", frames[1]);
    assert_eq!(frames[1]["result"]["tool"], "ro_status");
    assert_eq!(frames[1]["result"]["content"][0]["type"], "text");
    let decoded_content: Value = serde_json::from_str(
        frames[1]["result"]["content"][0]["text"]
            .as_str()
            .expect("content text string"),
    )
    .expect("content text parses as json");
    assert_eq!(decoded_content, frames[1]["result"]["structuredContent"]);
    assert!(frames[1]["result"]["data"].get("before_you_accept").is_none());
}

// verifies: B-0bf8e637
#[test]
fn staged_ro_mcp_bin_concurrent_spawn_no_etxtbsy_property() {
    use std::collections::BTreeSet;
    use std::sync::{Arc, Barrier, Mutex};

    let barrier = Arc::new(Barrier::new(12));
    let resolved_paths: Arc<Mutex<Vec<PathBuf>>> = Arc::new(Mutex::new(Vec::new()));

    // 1. Cold concurrent OnceLock race behind a Barrier across 12 worker threads.
    let handles: Vec<_> = (0..12)
        .map(|tid| {
            let b = Arc::clone(&barrier);
            let paths = Arc::clone(&resolved_paths);
            std::thread::spawn(move || {
                let sub_home = TempDir::new().unwrap();
                b.wait();
                let resolved = staged_ro_mcp_bin(sub_home.path());
                assert!(resolved.is_file(), "staged ro-mcp binary must exist");
                paths.lock().unwrap().push(resolved.clone());
                for iter in 0..3 {
                    let _ = Command::new("git").arg("--version").output();
                    let mut cmd = Command::new(&resolved);
                    cmd.arg("--manifest");
                    let out = output_with_etxtbsy_retry(
                        &mut cmd,
                        &format!("concurrent ro-mcp --manifest tid={tid} iter={iter}"),
                    );
                    assert!(out.status.success(), "tid={tid} iter={iter} --manifest failed");
                    let manifest: McpCapabilityManifest = serde_json::from_slice(&out.stdout)
                        .expect("parse concurrent ro-mcp manifest JSON");
                    manifest.validate().expect("manifest valid");
                }
            })
        })
        .collect();

    for handle in handles {
        handle.join().expect("concurrent staged_ro_mcp_bin thread panicked");
    }
    let unique: BTreeSet<PathBuf> = resolved_paths.lock().unwrap().iter().cloned().collect();
    assert_eq!(unique.len(), 1, "all 12 cold threads must receive identical ro-mcp path: {unique:?}");

    // 2. Deterministic ETXTBSY retry recovery, errno 26 Unix gating, exhaustion, and fail-fast.
    assert_eq!(
        is_etxtbsy(&std::io::Error::from_raw_os_error(26)),
        cfg!(unix)
    );
    for k in 0..40 {
        let mut attempts = 0usize;
        let val = retry_etxtbsy_with_delay(
            || {
                attempts += 1;
                if attempts <= k {
                    Err(std::io::Error::new(
                        std::io::ErrorKind::ExecutableFileBusy,
                        "synthetic busy",
                    ))
                } else {
                    Ok(k)
                }
            },
            40,
            std::time::Duration::ZERO,
            "synthetic mcp recovery",
        );
        assert_eq!(val, k);
        assert_eq!(attempts, k + 1);
    }

    let exhausted_attempts = Arc::new(Mutex::new(0usize));
    let ex_clone = Arc::clone(&exhausted_attempts);
    assert!(
        std::panic::catch_unwind(move || {
            retry_etxtbsy_with_delay::<(), _>(
                || {
                    *ex_clone.lock().unwrap() += 1;
                    Err(std::io::Error::new(
                        std::io::ErrorKind::ExecutableFileBusy,
                        "still busy",
                    ))
                },
                40,
                std::time::Duration::ZERO,
                "mcp exhaustion",
            )
        })
        .is_err()
    );
    assert_eq!(*exhausted_attempts.lock().unwrap(), 40);

    let ff_attempts = Arc::new(Mutex::new(0usize));
    let ff_clone = Arc::clone(&ff_attempts);
    assert!(
        std::panic::catch_unwind(move || {
            retry_etxtbsy_with_delay::<(), _>(
                || {
                    *ff_clone.lock().unwrap() += 1;
                    Err(std::io::Error::from(std::io::ErrorKind::NotFound))
                },
                40,
                std::time::Duration::ZERO,
                "mcp fail fast",
            )
        })
        .is_err()
    );
    assert_eq!(*ff_attempts.lock().unwrap(), 1);
}
