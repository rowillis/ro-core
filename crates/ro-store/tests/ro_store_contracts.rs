//! Integration tests for `ro-store` covering `SC-0001`, `SC-0002`, `SC-0003`, and `SC-0004`.

use std::collections::BTreeMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use ro_store::archive::{
    extract_zip_verified, validate_zip_bytes, ArchiveValidationOptions,
};
use ro_store::atomic::{
    append_jsonl_event, atomic_write_json, read_json, read_jsonl_events, sha256_hex,
};
use ro_store::contracts::{parse_and_validate_contract, round_trip_contract};
use ro_store::error::StoreErrorCode;
use ro_store::index::RoIndex;
use ro_store::lock::{LockMode, LockOptions, OsLockHandle};
use ro_store::store::{
    BehaviorFilter, BehaviorRecord, BehaviorStatus, EventFilter, EventRecord, GoalFilter,
    GoalRecord, GoalStatus, RoStore, STORE_SCHEMA_VERSION,
};
use serde_json::json;
use suite_contracts::approval::{
    ApprovalErrorCode, ApprovalProof, ApprovalProofKind, ApprovalReceipt, AuthorityPolicy,
    PersonSignedToken, SoDMode, SuiteSessionClaims, SuiteSessionToken,
};
use suite_contracts::handoff::{
    DeliverableHandoff, NfrToleranceBand, OutcomeOrigin, PinnedOutcome, ScopedJourney,
};
use suite_contracts::mcp::{
    McpCapabilityManifest, McpErrorCode, McpToolCapability, McpToolDescriptor, StagedChangeEntry,
    StagedMutationEnvelope,
};
use suite_contracts::provenance::{GoalProvenance, GoalProvenanceKind, PrGatePolicy};
use suite_contracts::CONTRACT_SCHEMA_VERSION;
use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn build_zip_bytes(entries: &[(&str, &[u8], Option<u32>)]) -> Vec<u8> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        for (name, data, unix_mode) in entries {
            let mut opts = SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            if let Some(mode) = unix_mode {
                opts = opts.unix_permissions(*mode);
            }
            writer.start_file(*name, opts).expect("start zip entry");
            writer.write_all(data).expect("write zip entry");
        }
        writer.finish().expect("finish zip");
    }
    cursor.into_inner()
}

fn assert_dir_empty(dir: &Path) {
    let entries: Vec<_> = fs::read_dir(dir)
        .expect("read dest dir")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect dir entries");
    assert!(
        entries.is_empty(),
        "expected destination directory to remain empty on rejection, found {:?}",
        entries
    );
}

fn contains_pid_file(root: &Path) -> bool {
    let Ok(read_dir) = fs::read_dir(root) else {
        return false;
    };
    for entry in read_dir.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if contains_pid_file(&path) {
                return true;
            }
        } else if path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("pid"))
        {
            return true;
        }
    }
    false
}

// ---------------------------------------------------------------------------
// SC-0001: suite-contracts serialization round-trips and validation
// ---------------------------------------------------------------------------

#[test]
fn sc0001_suite_contracts_approval_round_trip_and_validation() {
    let person_token = PersonSignedToken {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        approver_id: "rodney".to_string(),
        role: "owner".to_string(),
        action_digest: "sha256:abc123".to_string(),
        issued_at: 1_700_000_000,
        expires_at: 1_700_000_600,
        nonce: "0123456789abcdef0123456789abcdef".to_string(),
        public_key_hex: "aa".repeat(32),
        signature_hex: "bb".repeat(64),
    };
    let rt_person =
        round_trip_contract(&person_token, PersonSignedToken::validate).expect("person token");
    assert_eq!(rt_person, person_token);

    let session_token = SuiteSessionToken {
        claims: SuiteSessionClaims {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            issuer_id: "ro-suite-prod".to_string(),
            approver_id: "alice".to_string(),
            role: "reviewer".to_string(),
            action_digest: "sha256:def456".to_string(),
            issued_at: 1_700_000_000,
            expires_at: 1_700_000_300,
            nonce: "fedcba9876543210fedcba9876543210".to_string(),
        },
        signature_hex: "cc".repeat(64),
    };
    let rt_session =
        round_trip_contract(&session_token, SuiteSessionToken::validate).expect("session token");
    assert_eq!(rt_session, session_token);

    let proof = ApprovalProof::SuiteSession(session_token.clone());
    assert_eq!(proof.proof_kind(), ApprovalProofKind::SuiteSessionToken);
    let rt_proof = round_trip_contract(&proof, ApprovalProof::validate).expect("proof");
    assert_eq!(rt_proof, proof);

    let receipt = ApprovalReceipt {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        receipt_id: "RCPT-0001".to_string(),
        actor: "coder-agent".to_string(),
        approver_id: "alice".to_string(),
        role: "reviewer".to_string(),
        proof_kind: ApprovalProofKind::SuiteSessionToken,
        action_digest: "sha256:def456".to_string(),
        issued_at: 1_700_000_000,
        expires_at: 1_700_000_300,
        verified_at: 1_700_000_050,
        sod_mode: SoDMode::Regulated,
        nonce: "fedcba9876543210fedcba9876543210".to_string(),
    };
    let rt_receipt = round_trip_contract(&receipt, ApprovalReceipt::validate).expect("receipt");
    assert_eq!(rt_receipt, receipt);

    let mut approvers = BTreeMap::new();
    approvers.insert("alice".to_string(), "aa".repeat(32));
    let mut issuers = BTreeMap::new();
    issuers.insert("ro-suite-prod".to_string(), "dd".repeat(32));
    let mut roles = BTreeMap::new();
    roles.insert("goal_accept".to_string(), "reviewer".to_string());
    let policy = AuthorityPolicy {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        repo_id: "repo-0123456789abcdef".to_string(),
        sod_mode: SoDMode::Regulated,
        trusted_approver_keys: approvers,
        trusted_suite_issuer_keys: issuers,
        four_eyes_roles: roles,
        policy_signature_hex: "ee".repeat(64),
    };
    let rt_policy = round_trip_contract(&policy, AuthorityPolicy::validate).expect("policy");
    assert_eq!(rt_policy, policy);

    assert_eq!(
        ApprovalErrorCode::ApprovalTokenReplayed.as_str(),
        "approval_token_replayed"
    );

    // Self-approval in Regulated mode must fail validation.
    let mut bad_receipt = receipt;
    bad_receipt.actor = "alice".to_string();
    let err = round_trip_contract(&bad_receipt, ApprovalReceipt::validate).unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::SchemaViolation);
}

#[test]
fn sc0001_suite_contracts_mcp_handoff_and_provenance_round_trip() {
    let manifest = McpCapabilityManifest {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        tools: vec![
            McpToolDescriptor {
                name: "ro_status".to_string(),
                capability: McpToolCapability::ReadOnly,
                description: "Read repository status".to_string(),
                input_schema: json!({"type": "object", "properties": {}}),
            },
            McpToolDescriptor {
                name: "ro_goal_propose_amend".to_string(),
                capability: McpToolCapability::StagedMutation,
                description: "Stage goal amendment diff".to_string(),
                input_schema: json!({"type": "object", "required": ["goal_id"]}),
            },
        ],
    };
    let rt_manifest =
        round_trip_contract(&manifest, McpCapabilityManifest::validate).expect("manifest");
    assert_eq!(rt_manifest, manifest);

    let staged = StagedMutationEnvelope {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        stage_id: "STG-0001".to_string(),
        tool: "ro_goal_propose_amend".to_string(),
        actor: "mcp-client".to_string(),
        action_digest: "sha256:9999".to_string(),
        summary: "Update goal criterion wording".to_string(),
        changes: vec![StagedChangeEntry {
            path: ".ro/goals/GOAL-1/goal.json".to_string(),
            op: "modify".to_string(),
            before_digest: Some("sha256:1111".to_string()),
            after_digest: Some("sha256:2222".to_string()),
            diff_summary: "Clarified wording".to_string(),
        }],
        issued_at: 1_700_000_000,
        expires_at: 1_700_000_600,
    };
    let rt_staged =
        round_trip_contract(&staged, StagedMutationEnvelope::validate).expect("staged");
    assert_eq!(rt_staged, staged);
    assert_eq!(
        McpErrorCode::TestClockUnavailableInReleaseBuild.as_str(),
        "test_clock_unavailable_in_release_build"
    );

    let handoff = DeliverableHandoff {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        deliverable_id: "DEL-02".to_string(),
        version: 1,
        target_repo: "ro-core".to_string(),
        pinned_outcomes: vec![PinnedOutcome {
            outcome_id: "OUT-04".to_string(),
            version: 1,
            statement: "Durable crash-safe local storage".to_string(),
            origin: OutcomeOrigin::Engineering,
            success_metrics: vec!["0 corrupt writes under crash".to_string()],
        }],
        journeys: vec![ScopedJourney {
            journey_id: "JRN-01".to_string(),
            title: "Offline storage persistence".to_string(),
            actors: vec!["engineer".to_string()],
            failure_recovery: "Rebuild SQLite WAL index from canonical .ro/ files".to_string(),
        }],
        done_means: vec!["All CON-05 tests pass offline".to_string()],
        components: vec!["CMP-04".to_string()],
        contracts: vec!["CON-05".to_string()],
        adrs: vec!["SDEC-07".to_string()],
        nfr_bands: vec![NfrToleranceBand {
            metric: "index_query_ms".to_string(),
            target: 5.0,
            soft_warn: 20.0,
            hard_ceiling: 100.0,
        }],
        non_goals: vec!["Cloud sync".to_string()],
    };
    let rt_handoff =
        round_trip_contract(&handoff, DeliverableHandoff::validate).expect("handoff");
    assert_eq!(rt_handoff, handoff);

    let provenances = vec![
        GoalProvenance {
            kind: GoalProvenanceKind::Planned,
            deliverable_ref: Some("DEL-02@v1".to_string()),
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: None,
            reconciliation_ref: None,
        },
        GoalProvenance {
            kind: GoalProvenanceKind::TrackedUnplanned,
            deliverable_ref: None,
            tracker_ref: Some("ISSUE-42".to_string()),
            accountable_owner: "rodney".to_string(),
            break_glass_reason: None,
            reconciliation_ref: None,
        },
        GoalProvenance {
            kind: GoalProvenanceKind::EmergencyHotfix,
            deliverable_ref: None,
            tracker_ref: Some("INC-99".to_string()),
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("Zero-day production mitigation".to_string()),
            reconciliation_ref: Some("REC-99".to_string()),
        },
        GoalProvenance {
            kind: GoalProvenanceKind::Unlinked,
            deliverable_ref: None,
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: None,
            reconciliation_ref: None,
        },
    ];
    for prov in provenances {
        let rt = round_trip_contract(&prov, GoalProvenance::validate).expect("provenance");
        assert_eq!(rt, prov);
    }

    // Closed enum check (code quality rule 17): unrecognized provenance kind must fail closed.
    let bad_prov_json = r#"{"kind":"ad-hoc-unknown","deliverable_ref":null,"tracker_ref":null,"accountable_owner":"rodney","break_glass_reason":null,"reconciliation_ref":null}"#;
    let err = parse_and_validate_contract::<GoalProvenance, _>(
        bad_prov_json,
        GoalProvenance::validate,
    )
    .unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::SchemaViolation);

    let gate_json = serde_json::to_string(&PrGatePolicy::Governed).expect("serialize policy");
    assert_eq!(gate_json, "\"governed\"");
}

// ---------------------------------------------------------------------------
// SC-0002: OS FD locks, contention timeout, abrupt child exit release, zero .pid
// ---------------------------------------------------------------------------

#[test]
fn sc0002_lock_mutual_exclusion_timeout_and_zero_pid_files() {
    let dir = TempDir::new().expect("tempdir");
    let lock_path = dir.path().join(".ro").join(".store.lock");

    let guard1 = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_millis(200))
        .expect("acquire first lock");

    let err = OsLockHandle::acquire(
        &lock_path,
        LockOptions {
            mode: LockMode::Exclusive,
            timeout: Duration::from_millis(60),
            poll_interval: Duration::from_millis(10),
        },
    )
    .err()
    .expect("second exclusive lock must fail with contention timeout");
    assert_eq!(err.code(), StoreErrorCode::LockContentionTimeout);
    assert_eq!(err.code().as_str(), "lock_contention_timeout");

    assert!(
        !contains_pid_file(dir.path()),
        "must never create .pid lockfiles"
    );

    drop(guard1);

    let _guard2 = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_millis(200))
        .expect("reacquire lock after release");
    assert!(!contains_pid_file(dir.path()));
}

#[test]
fn sc0002_lock_child_holder_helper() {
    // Only executes when spawned by `sc0002_abrupt_child_exit_releases_os_lock`.
    let Ok(lock_path) = std::env::var("RO_STORE_LOCK_CHILD_PATH") else {
        return;
    };
    let _guard = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_secs(2))
        .expect("child acquire lock");
    println!("LOCKED");
    std::io::stdout().flush().expect("flush stdout");
    // Hold lock until parent kills this child process abruptly.
    std::thread::sleep(Duration::from_secs(30));
}

#[test]
fn sc0002_abrupt_child_exit_releases_os_lock() {
    let dir = TempDir::new().expect("tempdir");
    let lock_path = dir.path().join(".ro").join(".store.lock");
    let exe = std::env::current_exe().expect("current test exe");

    let mut child = Command::new(exe)
        .args(["--exact", "sc0002_lock_child_holder_helper", "--nocapture"])
        .env("RO_STORE_LOCK_CHILD_PATH", &lock_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn child lock holder");

    let stdout = child.stdout.take().expect("child stdout");
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let mut locked = false;
    while reader.read_line(&mut line).expect("read child stdout") > 0 {
        if line.trim() == "LOCKED" {
            locked = true;
            break;
        }
        line.clear();
    }
    assert!(locked, "child process did not signal LOCKED");

    // Contended lock must fail while child holds the OS FD lock.
    let err = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_millis(80))
        .err()
        .expect("lock should be held by child");
    assert_eq!(err.code(), StoreErrorCode::LockContentionTimeout);

    // Abruptly terminate the child process (SIGKILL on Unix / TerminateProcess on Windows).
    child.kill().expect("kill child");
    let _ = child.wait().expect("wait child");

    // Kernel must have released the FD lock automatically without any stale lock cleanup.
    let _guard = OsLockHandle::acquire_exclusive(&lock_path, Duration::from_millis(500))
        .expect("parent acquires lock immediately after child abrupt exit");
    assert!(!contains_pid_file(dir.path()));
}

// ---------------------------------------------------------------------------
// SC-0003: fsync atomic writes, JSONL appends, SQLite WAL ro-index & rebuild
// ---------------------------------------------------------------------------

#[test]
fn sc0003_atomic_writes_jsonl_events_wal_index_and_clean_rebuild() {
    let dir = TempDir::new().expect("tempdir");

    // 1. Atomic JSON write & overwrite without leftover temp files.
    let sample_path = dir.path().join("state").join("sample.json");
    atomic_write_json(&sample_path, &json!({"version": 1})).expect("atomic write v1");
    atomic_write_json(&sample_path, &json!({"version": 2})).expect("atomic write v2");
    let val: serde_json::Value = read_json(&sample_path).expect("read back json");
    assert_eq!(val["version"], 2);
    let state_entries: Vec<_> = fs::read_dir(dir.path().join("state"))
        .expect("read state dir")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect state entries");
    assert_eq!(
        state_entries.len(),
        1,
        "atomic write must not leave stray temp files"
    );

    // 2. Crash-safe JSONL event append & corrupt line refusal.
    let log_path = dir.path().join("events.jsonl");
    append_jsonl_event(&log_path, &json!({"seq": 1})).expect("append 1");
    append_jsonl_event(&log_path, &json!({"seq": 2})).expect("append 2");
    let items: Vec<serde_json::Value> = read_jsonl_events(&log_path).expect("read jsonl");
    assert_eq!(items.len(), 2);
    assert_eq!(items[1]["seq"], 2);

    // Append a simulated truncated/corrupt tail and verify strict reader fails closed.
    let mut f = fs::OpenOptions::new()
        .append(true)
        .open(&log_path)
        .expect("open log");
    f.write_all(b"{\"seq\": 3, \"broken\":").expect("write partial");
    let corrupt_err = read_jsonl_events::<serde_json::Value>(&log_path).unwrap_err();
    assert_eq!(corrupt_err.code(), StoreErrorCode::CorruptEventLog);

    // 3. RoStore canonical persistence + SQLite WAL ro-index queries.
    let store = RoStore::open(dir.path()).expect("open RoStore");
    assert_eq!(
        store.index().journal_mode().expect("journal mode").to_lowercase(),
        "wal"
    );

    let g1 = GoalRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        goal_id: "GOAL-1".to_string(),
        title: "Durable storage".to_string(),
        status: GoalStatus::Active,
        outcome_id: "O-1".to_string(),
        provenance: Some(GoalProvenance {
            kind: GoalProvenanceKind::Planned,
            deliverable_ref: Some("DEL-02@v1".to_string()),
            tracker_ref: None,
            accountable_owner: "rodney".to_string(),
            break_glass_reason: None,
            reconciliation_ref: None,
        }),
        created_at: "2026-12-02T00:00:00Z".to_string(),
        updated_at: "2026-12-02T00:00:00Z".to_string(),
    };
    let g2 = GoalRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        goal_id: "GOAL-2".to_string(),
        title: "Hotfix mitigation".to_string(),
        status: GoalStatus::Satisfied,
        outcome_id: "O-2".to_string(),
        provenance: Some(GoalProvenance {
            kind: GoalProvenanceKind::EmergencyHotfix,
            deliverable_ref: None,
            tracker_ref: Some("INC-1".to_string()),
            accountable_owner: "rodney".to_string(),
            break_glass_reason: Some("Urgent".to_string()),
            reconciliation_ref: None,
        }),
        created_at: "2026-12-02T00:01:00Z".to_string(),
        updated_at: "2026-12-02T00:01:00Z".to_string(),
    };
    store.write_goal(&g1).expect("write g1");
    store.write_goal(&g2).expect("write g2");

    let b1 = BehaviorRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-1".to_string(),
        outcome_id: "O-1".to_string(),
        supports: Vec::new(),
        statement: "Locks use OS FDs".to_string(),
        status: BehaviorStatus::Active,
        applies_to: vec!["crates/ro-store/src/lock.rs".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-02T00:00:00Z".to_string(),
        updated_at: "2026-12-02T00:00:00Z".to_string(),
    };
    let b2 = BehaviorRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-2".to_string(),
        outcome_id: "O-2".to_string(),
        supports: Vec::new(),
        statement: "Retired behavior".to_string(),
        status: BehaviorStatus::Retired,
        applies_to: vec!["crates/ro-store/src/archive.rs".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-02T00:00:00Z".to_string(),
        updated_at: "2026-12-02T00:00:00Z".to_string(),
    };
    store.write_behavior(&b1).expect("write b1");
    store.write_behavior(&b2).expect("write b2");

    let e1 = EventRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        event_id: "EVT-1".to_string(),
        goal_id: "GOAL-1".to_string(),
        event_type: "work.started".to_string(),
        actor: "coder".to_string(),
        timestamp: "2026-12-02T00:02:00Z".to_string(),
        payload: json!({"node_id": "WORK-1"}),
    };
    let e2 = EventRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        event_id: "EVT-2".to_string(),
        goal_id: "GOAL-1".to_string(),
        event_type: "evidence.recorded".to_string(),
        actor: "certifier".to_string(),
        timestamp: "2026-12-02T00:03:00Z".to_string(),
        payload: json!({"verdict": "pass"}),
    };
    store.append_event(&e1).expect("append e1");
    store.append_event(&e2).expect("append e2");

    // Verify filtered SQLite WAL queries work without scanning raw event files.
    let active_goals = store
        .index()
        .query_goals(&GoalFilter {
            status: Some(GoalStatus::Active),
            ..Default::default()
        })
        .expect("query active goals");
    assert_eq!(active_goals, vec![g1.clone()]);

    let hotfix_goals = store
        .index()
        .query_goals(&GoalFilter {
            provenance_kind: Some(GoalProvenanceKind::EmergencyHotfix),
            ..Default::default()
        })
        .expect("query hotfix goals");
    assert_eq!(hotfix_goals, vec![g2.clone()]);

    let lock_behaviors = store
        .index()
        .query_behaviors(&BehaviorFilter {
            status: Some(BehaviorStatus::Active),
            applies_to: Some("crates/ro-store/src/lock.rs".to_string()),
            ..Default::default()
        })
        .expect("query behaviors");
    assert_eq!(lock_behaviors, vec![b1.clone()]);

    // Temporarily rename raw events.jsonl to prove query_events reads from SQLite, not raw files.
    let raw_events_path = store.ro_dir().join("goals").join("GOAL-1").join("events.jsonl");
    let parked_events_path = store.ro_dir().join("goals").join("GOAL-1").join("events.jsonl.parked");
    fs::rename(&raw_events_path, &parked_events_path).expect("park raw events");
    let cert_events = store
        .index()
        .query_events(&EventFilter {
            goal_id: Some("GOAL-1".to_string()),
            event_type: Some("evidence.recorded".to_string()),
            actor: Some("certifier".to_string()),
        })
        .expect("query events from sqlite index");
    assert_eq!(cert_events, vec![e2.clone()]);
    fs::rename(&parked_events_path, &raw_events_path).expect("restore raw events");

    // 4. Delete disposable SQLite index files and prove clean rebuild from canonical `.ro/` files.
    let db_path = store.ro_dir().join("ro-index.sqlite");
    drop(store);
    let _ = fs::remove_file(&db_path);
    let _ = fs::remove_file(db_path.with_extension("sqlite-wal"));
    let _ = fs::remove_file(db_path.with_extension("sqlite-shm"));

    let reopened = RoStore::open(dir.path()).expect("reopen store");
    let stats = reopened.rebuild_index().expect("rebuild index");
    assert_eq!(stats.goals, 2);
    assert_eq!(stats.behaviors, 2);
    assert_eq!(stats.events, 2);

    let rebuilt_goals = reopened
        .index()
        .query_goals(&GoalFilter::default())
        .expect("query rebuilt goals");
    assert_eq!(rebuilt_goals.len(), 2);
    let rebuilt_events = reopened
        .index()
        .query_events(&EventFilter {
            goal_id: Some("GOAL-1".to_string()),
            ..Default::default()
        })
        .expect("query rebuilt events");
    assert_eq!(rebuilt_events, vec![e1, e2]);
}

#[test]
fn sc0003_jsonl_append_and_rebuild_recover_from_torn_tail() {
    let dir = TempDir::new().expect("tempdir");

    // 1. Torn partial tail after valid records: subsequent append must truncate tail, not merge.
    let log_path = dir.path().join("torn_after_valid.jsonl");
    append_jsonl_event(&log_path, &json!({"seq": 1})).expect("append 1");
    append_jsonl_event(&log_path, &json!({"seq": 2})).expect("append 2");
    {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&log_path)
            .expect("open log");
        f.write_all(b"{\"seq\": 3, \"torn\":").expect("write torn tail");
    }
    let err = read_jsonl_events::<serde_json::Value>(&log_path).unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::CorruptEventLog);

    append_jsonl_event(&log_path, &json!({"seq": 4})).expect("append after torn tail");
    let items: Vec<serde_json::Value> =
        read_jsonl_events(&log_path).expect("read after torn tail recovery");
    assert_eq!(items, vec![json!({"seq": 1}), json!({"seq": 2}), json!({"seq": 4})]);

    // 2. Torn first line (no newline anywhere in file): subsequent append truncates to 0 first.
    let first_torn = dir.path().join("torn_first_line.jsonl");
    fs::write(&first_torn, b"{\"seq\": 0, \"partial\":").expect("write torn first line");
    append_jsonl_event(&first_torn, &json!({"seq": 1})).expect("append after torn first line");
    let first_items: Vec<serde_json::Value> =
        read_jsonl_events(&first_torn).expect("read after torn first line recovery");
    assert_eq!(first_items, vec![json!({"seq": 1})]);

    // 3. Unterminated tail that happens to be valid JSON (missing '\n'): strict read rejects it
    //    and subsequent append truncates it instead of concatenating two JSON objects on one line.
    let no_nl = dir.path().join("missing_newline.jsonl");
    fs::write(&no_nl, b"{\"seq\":1}\n{\"seq\":2}").expect("write unterminated json");
    let no_nl_err = read_jsonl_events::<serde_json::Value>(&no_nl).unwrap_err();
    assert_eq!(no_nl_err.code(), StoreErrorCode::CorruptEventLog);
    append_jsonl_event(&no_nl, &json!({"seq": 3})).expect("append after missing newline");
    let no_nl_items: Vec<serde_json::Value> =
        read_jsonl_events(&no_nl).expect("read after missing newline recovery");
    assert_eq!(no_nl_items, vec![json!({"seq": 1}), json!({"seq": 3})]);

    // 4. End-to-end RoStore recovery: both append_event and direct rebuild_index survive a torn
    //    tail without poisoning other goals or diverging from SQLite ro-index.
    let store = RoStore::open(dir.path()).expect("open RoStore");
    let make_event = |goal_id: &str, event_id: &str, ts: &str| EventRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        event_id: event_id.to_string(),
        goal_id: goal_id.to_string(),
        event_type: "work.updated".to_string(),
        actor: "coder".to_string(),
        timestamp: ts.to_string(),
        payload: json!({"id": event_id}),
    };
    let e1 = make_event("GOAL-1", "EVT-1", "2026-12-02T00:01:00Z");
    let e2 = make_event("GOAL-1", "EVT-2", "2026-12-02T00:02:00Z");
    let e3 = make_event("GOAL-1", "EVT-3", "2026-12-02T00:03:00Z");
    let e_other = make_event("GOAL-2", "EVT-9", "2026-12-02T00:04:00Z");

    store.append_event(&e1).expect("append e1");
    store.append_event(&e2).expect("append e2");
    store.append_event(&e_other).expect("append e_other");

    let g1_log = store.ro_dir().join("goals").join("GOAL-1").join("events.jsonl");
    {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&g1_log)
            .expect("open g1 log");
        f.write_all(b"{\"schema_version\":\"1.0\",\"event_id\":\"EVT-CRASH")
            .expect("inject torn tail before append");
    }

    // Subsequent append_event recovers the torn tail and keeps canonical log & SQLite aligned.
    store.append_event(&e3).expect("append e3 after torn tail");
    assert_eq!(store.read_events("GOAL-1").expect("read g1"), vec![e1.clone(), e2.clone(), e3.clone()]);
    let stats_after_append = store.rebuild_index().expect("rebuild after append recovery");
    assert_eq!(stats_after_append.events, 4);
    assert_eq!(
        store
            .index()
            .query_events(&EventFilter {
                goal_id: Some("GOAL-1".to_string()),
                ..Default::default()
            })
            .expect("query g1 after append rebuild"),
        vec![e1.clone(), e2.clone(), e3.clone()]
    );

    // Direct rebuild_index after a torn tail (with no subsequent append) also recovers cleanly.
    {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&g1_log)
            .expect("open g1 log");
        f.write_all(b"{\"schema_version\":\"1.0\",\"event_id\":\"EVT-TORN-REBUILD")
            .expect("inject torn tail before rebuild");
    }
    let stats_after_rebuild = store
        .rebuild_index()
        .expect("rebuild_index must recover unterminated torn tail");
    assert_eq!(stats_after_rebuild.events, 4);
    assert_eq!(store.read_events("GOAL-1").expect("read g1 after rebuild"), vec![e1, e2, e3]);
    assert_eq!(store.read_events("GOAL-2").expect("read g2 after rebuild"), vec![e_other]);

    // A genuinely corrupt newline-terminated line must still fail closed on read and rebuild.
    {
        let mut f = fs::OpenOptions::new()
            .append(true)
            .open(&g1_log)
            .expect("open g1 log");
        f.write_all(b"{\"corrupt\":\n")
            .expect("inject corrupt terminated line");
    }
    assert_eq!(
        store.read_events("GOAL-1").unwrap_err().code(),
        StoreErrorCode::CorruptEventLog
    );
    assert_eq!(
        store.rebuild_index().unwrap_err().code(),
        StoreErrorCode::CorruptEventLog
    );
}

#[test]
fn sc0003_rejects_unsupported_schema_version_across_read_write_and_rebuild() {
    // 1. GoalRecord with unrecognized schema_version fails on write, read, and rebuild.
    {
        let dir = TempDir::new().expect("tempdir");
        let store = RoStore::open(dir.path()).expect("open RoStore");
        let bad_goal = GoalRecord {
            schema_version: "99.0".to_string(),
            goal_id: "GOAL-1".to_string(),
            title: "Bad version".to_string(),
            status: GoalStatus::Active,
            outcome_id: "O-1".to_string(),
            provenance: None,
            created_at: "2026-12-02T00:00:00Z".to_string(),
            updated_at: "2026-12-02T00:00:00Z".to_string(),
        };
        assert_eq!(
            store.write_goal(&bad_goal).unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );

        let gdir = store.ro_dir().join("goals").join("GOAL-1");
        fs::create_dir_all(&gdir).expect("mkdir goal dir");
        fs::write(
            gdir.join("goal.json"),
            serde_json::to_vec_pretty(&bad_goal).expect("serialize bad goal"),
        )
        .expect("write bad goal.json");
        assert_eq!(
            store.read_goal("GOAL-1").unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
        assert_eq!(
            store.rebuild_index().unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
    }

    // 2. BehaviorRecord with unrecognized schema_version fails on write, read, and rebuild.
    {
        let dir = TempDir::new().expect("tempdir");
        let store = RoStore::open(dir.path()).expect("open RoStore");
        let bad_behavior = BehaviorRecord {
            schema_version: "2.0".to_string(),
            behavior_id: "B-1".to_string(),
            outcome_id: "O-1".to_string(),
            supports: Vec::new(),
            statement: "Bad version".to_string(),
            status: BehaviorStatus::Active,
            applies_to: vec!["crates/ro-store/src/store.rs".to_string()],
            last_acknowledged: None,
            created_at: "2026-12-02T00:00:00Z".to_string(),
            updated_at: "2026-12-02T00:00:00Z".to_string(),
        };
        assert_eq!(
            store.write_behavior(&bad_behavior).unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );

        fs::write(
            store.ro_dir().join("behaviors").join("B-1.json"),
            serde_json::to_vec_pretty(&bad_behavior).expect("serialize bad behavior"),
        )
        .expect("write bad behavior.json");
        assert_eq!(
            store.read_behavior("B-1").unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
        assert_eq!(
            store.rebuild_index().unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
    }

    // 3. EventRecord with unrecognized schema_version fails on append, read, and rebuild.
    {
        let dir = TempDir::new().expect("tempdir");
        let store = RoStore::open(dir.path()).expect("open RoStore");
        let bad_event = EventRecord {
            schema_version: "0.9".to_string(),
            event_id: "EVT-1".to_string(),
            goal_id: "GOAL-1".to_string(),
            event_type: "work.started".to_string(),
            actor: "coder".to_string(),
            timestamp: "2026-12-02T00:00:00Z".to_string(),
            payload: json!({}),
        };
        assert_eq!(
            store.append_event(&bad_event).unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );

        let gdir = store.ro_dir().join("goals").join("GOAL-1");
        fs::create_dir_all(&gdir).expect("mkdir goal dir");
        let mut line = serde_json::to_string(&bad_event).expect("serialize bad event");
        line.push('\n');
        fs::write(gdir.join("events.jsonl"), line).expect("write bad events.jsonl");
        assert_eq!(
            store.read_events("GOAL-1").unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
        assert_eq!(
            store.rebuild_index().unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
    }
}

#[test]
fn sc0003_rejects_invalid_goal_provenance_on_read_write_and_rebuild() {
    let dir = TempDir::new().expect("tempdir");
    let store = RoStore::open(dir.path()).expect("open RoStore");

    let invalid_prov = GoalProvenance {
        kind: GoalProvenanceKind::Planned,
        deliverable_ref: None,
        tracker_ref: None,
        accountable_owner: "".to_string(),
        break_glass_reason: None,
        reconciliation_ref: None,
    };
    let bad_goal = GoalRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        goal_id: "GOAL-1".to_string(),
        title: "Invalid provenance".to_string(),
        status: GoalStatus::Active,
        outcome_id: "O-1".to_string(),
        provenance: Some(invalid_prov),
        created_at: "2026-12-02T00:00:00Z".to_string(),
        updated_at: "2026-12-02T00:00:00Z".to_string(),
    };
    assert_eq!(
        store.write_goal(&bad_goal).unwrap_err().code(),
        StoreErrorCode::SchemaViolation
    );

    let gdir = store.ro_dir().join("goals").join("GOAL-1");
    fs::create_dir_all(&gdir).expect("mkdir goal dir");
    fs::write(
        gdir.join("goal.json"),
        serde_json::to_vec_pretty(&bad_goal).expect("serialize bad goal"),
    )
    .expect("write hand-edited goal.json");

    assert_eq!(
        store.read_goal("GOAL-1").unwrap_err().code(),
        StoreErrorCode::SchemaViolation
    );
    assert_eq!(
        store.rebuild_index().unwrap_err().code(),
        StoreErrorCode::SchemaViolation
    );
}

#[test]
fn sc0003_rejects_dot_unsafe_and_mismatched_ids_across_store_operations() {
    let dir = TempDir::new().expect("tempdir");
    let store = RoStore::open(dir.path()).expect("open RoStore");

    for bad_id in [".", "..", "", "   ", "a/b", "a\\b", "a\0b"] {
        let bad_goal = GoalRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            goal_id: bad_id.to_string(),
            title: "Bad id".to_string(),
            status: GoalStatus::Active,
            outcome_id: "O-1".to_string(),
            provenance: None,
            created_at: "2026-12-02T00:00:00Z".to_string(),
            updated_at: "2026-12-02T00:00:00Z".to_string(),
        };
        assert_eq!(
            store.write_goal(&bad_goal).unwrap_err().code(),
            StoreErrorCode::SchemaViolation,
            "write_goal should reject {bad_id:?}"
        );
        assert_eq!(
            store.read_goal(bad_id).unwrap_err().code(),
            StoreErrorCode::SchemaViolation,
            "read_goal should reject {bad_id:?}"
        );

        let bad_behavior = BehaviorRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            behavior_id: bad_id.to_string(),
            outcome_id: "O-1".to_string(),
            supports: Vec::new(),
            statement: "Bad id".to_string(),
            status: BehaviorStatus::Active,
            applies_to: vec![],
            last_acknowledged: None,
            created_at: "2026-12-02T00:00:00Z".to_string(),
            updated_at: "2026-12-02T00:00:00Z".to_string(),
        };
        assert_eq!(
            store.write_behavior(&bad_behavior).unwrap_err().code(),
            StoreErrorCode::SchemaViolation,
            "write_behavior should reject {bad_id:?}"
        );
        assert_eq!(
            store.read_behavior(bad_id).unwrap_err().code(),
            StoreErrorCode::SchemaViolation,
            "read_behavior should reject {bad_id:?}"
        );

        let bad_event_goal = EventRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            event_id: "EVT-1".to_string(),
            goal_id: bad_id.to_string(),
            event_type: "work.started".to_string(),
            actor: "coder".to_string(),
            timestamp: "2026-12-02T00:00:00Z".to_string(),
            payload: json!({}),
        };
        assert_eq!(
            store.append_event(&bad_event_goal).unwrap_err().code(),
            StoreErrorCode::SchemaViolation,
            "append_event should reject goal_id {bad_id:?}"
        );
        assert_eq!(
            store.read_events(bad_id).unwrap_err().code(),
            StoreErrorCode::SchemaViolation,
            "read_events should reject {bad_id:?}"
        );

        let bad_event_id = EventRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            event_id: bad_id.to_string(),
            goal_id: "GOAL-1".to_string(),
            event_type: "work.started".to_string(),
            actor: "coder".to_string(),
            timestamp: "2026-12-02T00:00:00Z".to_string(),
            payload: json!({}),
        };
        assert_eq!(
            store.append_event(&bad_event_id).unwrap_err().code(),
            StoreErrorCode::SchemaViolation,
            "append_event should reject event_id {bad_id:?}"
        );
    }

    // Ensure "." did not create `.ro/goals/goal.json` outside a goal subdirectory.
    assert!(
        !store.ro_dir().join("goals").join("goal.json").exists(),
        "must not write .ro/goals/goal.json for goal_id '.'"
    );

    // Mismatched ID inside a canonical file vs its path must fail closed on read and rebuild.
    {
        let dir2 = TempDir::new().expect("tempdir");
        let store2 = RoStore::open(dir2.path()).expect("open RoStore");
        let gdir = store2.ro_dir().join("goals").join("GOAL-1");
        fs::create_dir_all(&gdir).expect("mkdir goal dir");
        let mismatched = GoalRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            goal_id: "GOAL-OTHER".to_string(),
            title: "Mismatched".to_string(),
            status: GoalStatus::Active,
            outcome_id: "O-1".to_string(),
            provenance: None,
            created_at: "2026-12-02T00:00:00Z".to_string(),
            updated_at: "2026-12-02T00:00:00Z".to_string(),
        };
        fs::write(
            gdir.join("goal.json"),
            serde_json::to_vec_pretty(&mismatched).expect("serialize"),
        )
        .expect("write mismatched goal");
        assert_eq!(
            store2.read_goal("GOAL-1").unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
        assert_eq!(
            store2.rebuild_index().unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
    }

    {
        let dir3 = TempDir::new().expect("tempdir");
        let store3 = RoStore::open(dir3.path()).expect("open RoStore");
        let mismatched = BehaviorRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            behavior_id: "B-OTHER".to_string(),
            outcome_id: "O-1".to_string(),
            supports: Vec::new(),
            statement: "Mismatched".to_string(),
            status: BehaviorStatus::Active,
            applies_to: vec![],
            last_acknowledged: None,
            created_at: "2026-12-02T00:00:00Z".to_string(),
            updated_at: "2026-12-02T00:00:00Z".to_string(),
        };
        fs::write(
            store3.ro_dir().join("behaviors").join("B-1.json"),
            serde_json::to_vec_pretty(&mismatched).expect("serialize"),
        )
        .expect("write mismatched behavior");
        assert_eq!(
            store3.read_behavior("B-1").unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
        assert_eq!(
            store3.rebuild_index().unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
    }

    {
        let dir4 = TempDir::new().expect("tempdir");
        let store4 = RoStore::open(dir4.path()).expect("open RoStore");
        let gdir = store4.ro_dir().join("goals").join("GOAL-1");
        fs::create_dir_all(&gdir).expect("mkdir goal dir");
        let mismatched = EventRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            event_id: "EVT-1".to_string(),
            goal_id: "GOAL-OTHER".to_string(),
            event_type: "work.started".to_string(),
            actor: "coder".to_string(),
            timestamp: "2026-12-02T00:00:00Z".to_string(),
            payload: json!({}),
        };
        let mut line = serde_json::to_string(&mismatched).expect("serialize");
        line.push('\n');
        fs::write(gdir.join("events.jsonl"), line).expect("write mismatched event");
        assert_eq!(
            store4.read_events("GOAL-1").unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
        assert_eq!(
            store4.rebuild_index().unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
    }
}

// ---------------------------------------------------------------------------
// SC-0004: Strict zip validation rejecting traversal, symlinks, .git, collisions, digest mismatch
// ---------------------------------------------------------------------------

#[test]
fn sc0004_zip_rejects_path_traversal_before_extraction() {
    let dir = TempDir::new().expect("tempdir");
    let dest = dir.path().join("out");
    fs::create_dir_all(&dest).expect("mkdir dest");

    for bad_name in ["../escape.txt", "safe/../../escape.txt", "/etc/passwd", "win\\path.txt"] {
        let zip_bytes = build_zip_bytes(&[("good.txt", b"ok", None), (bad_name, b"bad", None)]);
        let archive_path = dir.path().join("traversal.zip");
        fs::write(&archive_path, &zip_bytes).expect("write zip");

        let err = extract_zip_verified(&archive_path, &dest, &ArchiveValidationOptions::default())
            .unwrap_err();
        assert_eq!(
            err.code(),
            StoreErrorCode::ArchivePathTraversal,
            "failed for {bad_name}"
        );
        assert_dir_empty(&dest);
    }
}

fn patch_zip_entry_unix_mode(zip_bytes: &mut [u8], target_name: &str, unix_mode: u16) {
    const CD_SIG: [u8; 4] = [0x50, 0x4b, 0x01, 0x02];
    let mut patched = false;
    let mut pos = 0;
    while pos + 46 <= zip_bytes.len() {
        if zip_bytes[pos..pos + 4] == CD_SIG {
            let name_len = u16::from_le_bytes([zip_bytes[pos + 28], zip_bytes[pos + 29]]) as usize;
            let extra_len = u16::from_le_bytes([zip_bytes[pos + 30], zip_bytes[pos + 31]]) as usize;
            let comment_len =
                u16::from_le_bytes([zip_bytes[pos + 32], zip_bytes[pos + 33]]) as usize;
            let name_start = pos + 46;
            let name_end = name_start + name_len;
            if name_end <= zip_bytes.len() && &zip_bytes[name_start..name_end] == target_name.as_bytes() {
                // Host OS = 3 (Unix) in version_made_by high byte; Unix mode in upper 16 bits of external_file_attributes.
                zip_bytes[pos + 5] = 3;
                let mode_le = unix_mode.to_le_bytes();
                zip_bytes[pos + 40] = mode_le[0];
                zip_bytes[pos + 41] = mode_le[1];
                patched = true;
            }
            pos = name_end + extra_len + comment_len;
        } else {
            pos += 1;
        }
    }
    assert!(patched, "failed to find central directory entry {target_name}");
}

#[test]
fn sc0004_zip_rejects_symlinks_and_special_entries_before_extraction() {
    let dir = TempDir::new().expect("tempdir");
    let dest = dir.path().join("out");
    fs::create_dir_all(&dest).expect("mkdir dest");

    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        writer.start_file("good.txt", opts).expect("start good");
        writer.write_all(b"ok").expect("write good");
        writer
            .add_symlink("link.txt", "/etc/passwd", opts)
            .expect("add symlink");
        writer.finish().expect("finish zip");
    }
    let archive_path = dir.path().join("symlink.zip");
    fs::write(&archive_path, cursor.into_inner()).expect("write zip");

    let err = extract_zip_verified(&archive_path, &dest, &ArchiveValidationOptions::default())
        .unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::ArchiveSymlinkForbidden);
    assert_dir_empty(&dest);

    for (label, entry_name, special_mode) in [
        ("fifo", "pipe.fifo", 0o010644_u16),
        ("char_device", "dev.chr", 0o020600_u16),
        ("block_device", "dev.blk", 0o060600_u16),
        ("socket", "ipc.sock", 0o140755_u16),
    ] {
        let mut zip_bytes = build_zip_bytes(&[
            ("good.txt", b"ok", None),
            (entry_name, b"", Some(0o644)),
        ]);
        patch_zip_entry_unix_mode(&mut zip_bytes, entry_name, special_mode);

        // Confirm the fixture actually carries the non-symlink special mode bits.
        {
            let mut archive = zip::ZipArchive::new(std::io::Cursor::new(&zip_bytes))
                .expect("read special zip fixture");
            let entry = archive.by_name(entry_name).expect("find special entry");
            assert!(!entry.is_symlink(), "{label} fixture must not be a symlink");
            assert_eq!(
                entry.unix_mode(),
                Some(u32::from(special_mode)),
                "{label} fixture must carry unix_mode {special_mode:#o}"
            );
        }

        let special_archive = dir.path().join(format!("{label}.zip"));
        fs::write(&special_archive, &zip_bytes).expect("write special zip");

        let err = extract_zip_verified(
            &special_archive,
            &dest,
            &ArchiveValidationOptions::default(),
        )
        .unwrap_err();
        assert_eq!(
            err.code(),
            StoreErrorCode::ArchiveSymlinkForbidden,
            "expected archive_symlink_forbidden for {label} ({special_mode:#o})"
        );
        assert_dir_empty(&dest);
    }
}

#[test]
fn sc0004_zip_rejects_git_dir_paths_before_extraction() {
    let dir = TempDir::new().expect("tempdir");
    let dest = dir.path().join("out");
    fs::create_dir_all(&dest).expect("mkdir dest");

    for bad_name in [".git/config", "nested/.GIT/HEAD"] {
        let zip_bytes = build_zip_bytes(&[("good.txt", b"ok", None), (bad_name, b"evil", None)]);
        let archive_path = dir.path().join("gitdir.zip");
        fs::write(&archive_path, &zip_bytes).expect("write zip");

        let err = extract_zip_verified(&archive_path, &dest, &ArchiveValidationOptions::default())
            .unwrap_err();
        assert_eq!(
            err.code(),
            StoreErrorCode::ArchiveGitDirForbidden,
            "failed for {bad_name}"
        );
        assert_dir_empty(&dest);
    }
}

#[test]
fn sc0004_zip_rejects_duplicate_and_case_folded_collisions_before_extraction() {
    let dir = TempDir::new().expect("tempdir");
    let dest = dir.path().join("out");
    fs::create_dir_all(&dest).expect("mkdir dest");

    let case_zip = build_zip_bytes(&[
        ("docs/Readme.md", b"one", None),
        ("docs/readme.md", b"two", None),
    ]);
    let archive_path = dir.path().join("case.zip");
    fs::write(&archive_path, &case_zip).expect("write case zip");

    let err = extract_zip_verified(&archive_path, &dest, &ArchiveValidationOptions::default())
        .unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::ArchiveCaseCollision);
    assert_dir_empty(&dest);

    // Craft a zip with exact duplicate filenames ("dup1.txt" appearing twice) by rewriting
    // the equal-length filename bytes of "dup2.txt" to "dup1.txt" in both local & central headers.
    let mut dup_zip = build_zip_bytes(&[("dup1.txt", b"one", None), ("dup2.txt", b"two", None)]);
    for window_start in 0..dup_zip.len().saturating_sub(8) {
        if &dup_zip[window_start..window_start + 8] == b"dup2.txt" {
            dup_zip[window_start..window_start + 8].copy_from_slice(b"dup1.txt");
        }
    }
    fs::write(&archive_path, &dup_zip).expect("write dup zip");
    let err = extract_zip_verified(&archive_path, &dest, &ArchiveValidationOptions::default())
        .unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::ArchiveCaseCollision);
    assert_dir_empty(&dest);
}

#[test]
fn sc0004_zip_rejects_unicode_normalization_collisions_before_extraction() {
    let dir = TempDir::new().expect("tempdir");
    let dest = dir.path().join("out");
    fs::create_dir_all(&dest).expect("mkdir dest");

    let cases: &[(&str, &[(&str, &[u8], Option<u32>)])] = &[
        // Exact FIND-0009 reproducer: NFC vs NFD "café.txt"
        (
            "nfc_vs_nfd_latin",
            &[
                ("caf\u{00e9}.txt", b"nfc", None),
                ("cafe\u{0301}.txt", b"nfd", None),
            ],
        ),
        // Combined case folding + NFC vs NFD
        (
            "case_and_nfc_vs_nfd",
            &[
                ("CAF\u{00c9}.txt", b"upper_nfc", None),
                ("cafe\u{0301}.txt", b"lower_nfd", None),
            ],
        ),
        // Combining marks in different non-canonical order (ccc 230 vs ccc 220)
        (
            "combining_mark_order",
            &[
                ("e\u{0301}\u{0323}.txt", b"order1", None),
                ("e\u{0323}\u{0301}.txt", b"order2", None),
            ],
        ),
        // Hangul precomposed syllable vs decomposed Jamo
        (
            "hangul_nfc_vs_nfd",
            &[
                ("\u{ac00}.txt", b"hangul_nfc", None),
                ("\u{1100}\u{1161}.txt", b"hangul_nfd", None),
            ],
        ),
        // Singleton canonical decomposition (Angstrom Sign U+212B vs A-ring U+00C5 / NFD)
        (
            "singleton_angstrom",
            &[
                ("\u{212b}.txt", b"angstrom", None),
                ("a\u{030a}.txt", b"a_ring_nfd", None),
            ],
        ),
        // File vs directory prefix collision across NFC/NFD boundary
        (
            "nfc_file_vs_nfd_dir_prefix",
            &[
                ("caf\u{00e9}", b"file", None),
                ("cafe\u{0301}/nested.txt", b"nested", None),
            ],
        ),
    ];

    for (label, entries) in cases {
        let zip_bytes = build_zip_bytes(entries);
        let archive_path = dir.path().join(format!("{label}.zip"));
        fs::write(&archive_path, &zip_bytes).expect("write unicode collision zip");

        let err = extract_zip_verified(&archive_path, &dest, &ArchiveValidationOptions::default())
            .unwrap_err();
        assert_eq!(
            err.code(),
            StoreErrorCode::ArchiveCaseCollision,
            "expected archive_case_collision for {label}, got {err:?}"
        );
        assert_dir_empty(&dest);
    }

    // Distinct Unicode names that are NOT canonically equivalent must still extract cleanly.
    let distinct_zip = build_zip_bytes(&[
        ("caf\u{00e9}.txt", b"accented", None),
        ("cafe.txt", b"plain", None),
    ]);
    let distinct_path = dir.path().join("distinct_unicode.zip");
    fs::write(&distinct_path, &distinct_zip).expect("write distinct zip");
    let manifest =
        extract_zip_verified(&distinct_path, &dest, &ArchiveValidationOptions::default())
            .expect("distinct unicode names must extract");
    assert_eq!(manifest.entries.len(), 2);
}

#[test]
fn sc0004_zip_rejects_file_directory_prefix_collisions_before_extraction() {
    let dir = TempDir::new().expect("tempdir");
    let dest = dir.path().join("out");
    fs::create_dir_all(&dest).expect("mkdir dest");

    let collision_cases: &[(&str, &[(&str, &[u8], Option<u32>)])] = &[
        (
            "file_before_descendant",
            &[("a", b"file", None), ("a/b", b"nested", None)],
        ),
        (
            "descendant_before_file",
            &[("a/b", b"nested", None), ("a", b"file", None)],
        ),
        (
            "case_folded_file_before_descendant",
            &[("A", b"file", None), ("a/b", b"nested", None)],
        ),
        (
            "case_folded_descendant_before_file",
            &[("a/b", b"nested", None), ("A", b"file", None)],
        ),
        (
            "nested_case_folded_prefix",
            &[("dir/A", b"file", None), ("DIR/a/b/c", b"nested", None)],
        ),
    ];

    for (label, entries) in collision_cases {
        let zip_bytes = build_zip_bytes(entries);
        let archive_path = dir.path().join(format!("{label}.zip"));
        fs::write(&archive_path, &zip_bytes).expect("write zip");

        let err = extract_zip_verified(&archive_path, &dest, &ArchiveValidationOptions::default())
            .unwrap_err();
        assert_eq!(
            err.code(),
            StoreErrorCode::ArchiveCaseCollision,
            "expected ArchiveCaseCollision for {label}, got {err:?}"
        );
        assert_dir_empty(&dest);
    }

    // Explicit directory entry under a regular file prefix must also be rejected.
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        writer.start_file("a", opts).expect("start file");
        writer.write_all(b"file").expect("write file");
        writer.add_directory("a/b/", opts).expect("add directory");
        writer.finish().expect("finish zip");
    }
    let dir_collision_path = dir.path().join("file_vs_explicit_subdir.zip");
    fs::write(&dir_collision_path, cursor.into_inner()).expect("write zip");
    let err = extract_zip_verified(&dir_collision_path, &dest, &ArchiveValidationOptions::default())
        .unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::ArchiveCaseCollision);
    assert_dir_empty(&dest);

    // Valid archive with an explicit parent directory entry and child file must still succeed.
    let mut valid_cursor = std::io::Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut valid_cursor);
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        writer.add_directory("nested/", opts).expect("add dir");
        writer
            .start_file("nested/ok.txt", opts)
            .expect("start file");
        writer.write_all(b"ok").expect("write file");
        writer.finish().expect("finish zip");
    }
    let valid_path = dir.path().join("valid_explicit_dir.zip");
    fs::write(&valid_path, valid_cursor.into_inner()).expect("write valid zip");
    let manifest =
        extract_zip_verified(&valid_path, &dest, &ArchiveValidationOptions::default())
            .expect("valid explicit dir archive must extract");
    assert_eq!(manifest.entries.len(), 1);
    assert_eq!(
        fs::read_to_string(dest.join("nested/ok.txt")).expect("read extracted"),
        "ok"
    );
}

#[test]
fn sc0004_zip_rejects_digest_mismatch_and_accepts_valid_archive() {
    let dir = TempDir::new().expect("tempdir");
    let dest = dir.path().join("out");
    fs::create_dir_all(&dest).expect("mkdir dest");

    let zip_bytes = build_zip_bytes(&[
        ("manifest.json", br#"{"ok":true}"#, Some(0o100644)),
        ("nested/data.txt", b"hello world", Some(0o100644)),
    ]);
    let archive_path = dir.path().join("valid.zip");
    fs::write(&archive_path, &zip_bytes).expect("write valid zip");

    // Archive-level digest mismatch must fail before extracting anything.
    let bad_opts = ArchiveValidationOptions {
        expected_archive_digest: Some(format!("sha256:{}", "0".repeat(64))),
        expected_entry_digests: BTreeMap::new(),
    };
    let err = extract_zip_verified(&archive_path, &dest, &bad_opts).unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::ArchiveDigestMismatch);
    assert_dir_empty(&dest);

    // Entry-level content_digest mismatch must fail before extracting anything.
    let mut bad_entry_digests = BTreeMap::new();
    bad_entry_digests.insert("nested/data.txt".to_string(), format!("sha256:{}", "f".repeat(64)));
    let bad_entry_opts = ArchiveValidationOptions {
        expected_archive_digest: None,
        expected_entry_digests: bad_entry_digests,
    };
    let err = extract_zip_verified(&archive_path, &dest, &bad_entry_opts).unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::ArchiveDigestMismatch);
    assert_dir_empty(&dest);

    // Unrecognized digest format must fail closed (rule 17).
    let bad_fmt_opts = ArchiveValidationOptions {
        expected_archive_digest: Some("md5:deadbeef".to_string()),
        expected_entry_digests: BTreeMap::new(),
    };
    let err = validate_zip_bytes(&zip_bytes, &bad_fmt_opts).unwrap_err();
    assert_eq!(err.code(), StoreErrorCode::SchemaViolation);

    // Valid archive with matching archive + entry digests extracts cleanly.
    let actual_archive_digest = format!("sha256:{}", sha256_hex(&zip_bytes));
    let mut good_entry_digests = BTreeMap::new();
    good_entry_digests.insert(
        "nested/data.txt".to_string(),
        format!("sha256:{}", sha256_hex(b"hello world")),
    );
    let good_opts = ArchiveValidationOptions {
        expected_archive_digest: Some(actual_archive_digest.clone()),
        expected_entry_digests: good_entry_digests,
    };
    let manifest = extract_zip_verified(&archive_path, &dest, &good_opts).expect("extract valid");
    assert_eq!(manifest.archive_digest, actual_archive_digest);
    assert_eq!(manifest.entries.len(), 2);
    assert_eq!(
        fs::read_to_string(dest.join("nested/data.txt")).expect("read extracted"),
        "hello world"
    );
}

#[test]
fn os_lock_handles_duration_max_shared_concurrency_and_locked_index_rebuild() {
    let dir = TempDir::new().expect("tempdir");

    // 1. FIND-0011: Duration::MAX must not overflow/panic Instant::now() + timeout.
    let max_lock = dir.path().join(".max.lock");
    let guard_max = OsLockHandle::acquire(&max_lock, LockOptions::exclusive(Duration::MAX))
        .expect("acquire Duration::MAX lock without panic");
    drop(guard_max);

    // 2. FIND-0012: Shared locks permit concurrent shared readers and exclude exclusive writers.
    let shared_lock = dir.path().join(".shared.lock");
    let s1 = OsLockHandle::acquire_shared(&shared_lock, Duration::from_millis(200))
        .expect("first shared lock");
    let s2 = OsLockHandle::acquire_shared(&shared_lock, Duration::from_millis(200))
        .expect("second concurrent shared lock");
    let ex_err = OsLockHandle::acquire_exclusive(&shared_lock, Duration::from_millis(80))
        .expect_err("exclusive lock must time out while shared locks held");
    assert_eq!(ex_err.code(), StoreErrorCode::LockContentionTimeout);
    drop(s1);
    drop(s2);
    let ex_ok = OsLockHandle::acquire_exclusive(&shared_lock, Duration::from_millis(200))
        .expect("exclusive lock succeeds once shared guards drop");
    drop(ex_ok);

    // 3. FIND-0013: Direct RoIndex::rebuild_from_canonical acquires .store.lock and:
    // (a) waits for a transiently held .store.lock and completes once released; and
    // (b) fails with LockContentionTimeout (leaving existing index untouched) when .store.lock is held past timeout.
    let store = RoStore::open(dir.path()).expect("open RoStore");
    store
        .write_goal(&GoalRecord {
            schema_version: STORE_SCHEMA_VERSION.to_string(),
            goal_id: "GOAL-LOCKED".to_string(),
            title: "Locked rebuild".to_string(),
            status: GoalStatus::Active,
            outcome_id: "O-1".to_string(),
            provenance: None,
            created_at: "2026-12-02T00:00:00Z".to_string(),
            updated_at: "2026-12-02T00:00:00Z".to_string(),
        })
        .expect("write goal");

    let held_guard = store.lock_exclusive(Duration::from_secs(1)).expect("hold .store.lock");
    let ro_dir = store.ro_dir().to_path_buf();
    let db_path = ro_dir.join("ro-index.sqlite");
    let (ready_tx, ready_rx) = std::sync::mpsc::channel();
    let (tx, rx) = std::sync::mpsc::channel();
    let ro_dir_bg = ro_dir.clone();
    let db_path_bg = db_path.clone();
    let t = std::thread::spawn(move || {
        let idx = RoIndex::open(&db_path_bg).expect("open index");
        ready_tx.send(()).expect("signal ready");
        let started = std::time::Instant::now();
        let stats = idx
            .rebuild_from_canonical(&ro_dir_bg)
            .expect("rebuild after .store.lock released");
        tx.send((started.elapsed(), stats)).expect("send result");
    });
    ready_rx.recv().expect("wait for rebuild thread");
    std::thread::sleep(Duration::from_millis(140));
    drop(held_guard);
    let (waited, stats) = rx.recv().expect("recv rebuild stats");
    t.join().unwrap();
    assert!(
        waited >= Duration::from_millis(80),
        "expected rebuild_from_canonical to block on .store.lock, waited {waited:?}"
    );
    assert_eq!(stats.goals, 1);

    // Add GOAL-LOCKED-2 directly to canonical JSON without updating the index yet.
    let g2 = GoalRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        goal_id: "GOAL-LOCKED-2".to_string(),
        title: "Locked rebuild 2".to_string(),
        status: GoalStatus::Active,
        outcome_id: "O-2".to_string(),
        provenance: None,
        created_at: "2026-12-02T00:00:01Z".to_string(),
        updated_at: "2026-12-02T00:00:01Z".to_string(),
    };
    atomic_write_json(&ro_dir.join("goals/GOAL-LOCKED-2/goal.json"), &g2)
        .expect("write second canonical goal");

    let held_past_timeout = store
        .lock_exclusive(Duration::from_secs(6))
        .expect("hold .store.lock past rebuild timeout");
    let idx = RoIndex::open(&db_path).expect("open index");
    let err = idx
        .rebuild_from_canonical(&ro_dir)
        .expect_err("rebuild_from_canonical must refuse with LockContentionTimeout while .store.lock is held");
    assert_eq!(err.code(), StoreErrorCode::LockContentionTimeout);
    assert_eq!(
        idx.query_goals(&GoalFilter::default())
            .expect("query index after refused rebuild")
            .len(),
        1,
        "refused rebuild must leave existing SQLite index untouched"
    );
    drop(held_past_timeout);

    let stats2 = idx
        .rebuild_from_canonical(&ro_dir)
        .expect("rebuild succeeds once .store.lock is released");
    assert_eq!(stats2.goals, 2);
    assert_eq!(
        idx.query_goals(&GoalFilter::default())
            .expect("query index after successful rebuild")
            .len(),
        2
    );
}

// verifies: B-29645faa
#[test]
fn ro_store_open_auto_rebuilds_missing_sqlite_index_from_canonical_files() {
    let tmp = TempDir::new().expect("tempdir");
    let store = RoStore::open(tmp.path()).expect("open fresh store");
    let g1 = GoalRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        goal_id: "GOAL-REBUILD-1".to_string(),
        title: "First canonical goal".to_string(),
        status: GoalStatus::Active,
        outcome_id: "O-1".to_string(),
        provenance: None,
        created_at: "2026-12-01T00:00:00Z".to_string(),
        updated_at: "2026-12-01T00:00:00Z".to_string(),
    };
    store.write_goal(&g1).expect("write goal");
    let b1 = BehaviorRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-REBUILD-1".to_string(),
        outcome_id: "O-1".to_string(),
        supports: Vec::new(),
        statement: "Index rebuild restores behaviors automatically".to_string(),
        status: BehaviorStatus::Active,
        applies_to: vec!["crates/ro-store/**".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-01T00:00:00Z".to_string(),
        updated_at: "2026-12-01T00:00:00Z".to_string(),
    };
    store.write_behavior(&b1).expect("write behavior");
    let ev = EventRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        event_id: "EVT-0001".to_string(),
        goal_id: "GOAL-REBUILD-1".to_string(),
        event_type: "goal.created".to_string(),
        actor: "tester".to_string(),
        timestamp: "2026-12-01T00:00:00Z".to_string(),
        payload: serde_json::json!({}),
    };
    store.append_event(&ev).expect("append event");
    drop(store);

    // Delete disposable SQLite index files (simulating fresh git clone where ro-index.sqlite* is gitignored)
    let ro_dir = tmp.path().join(".ro");
    for suffix in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm"] {
        let p = ro_dir.join(suffix);
        if p.exists() {
            fs::remove_file(&p).expect("remove sqlite file");
        }
    }

    let reopened = RoStore::open(tmp.path()).expect("reopen store with missing index");
    let goals = reopened
        .index()
        .query_goals(&GoalFilter::default())
        .expect("query goals after auto-rebuild");
    assert_eq!(goals.len(), 1);
    assert_eq!(goals[0].goal_id, "GOAL-REBUILD-1");

    let behaviors = reopened
        .index()
        .query_behaviors(&BehaviorFilter::default())
        .expect("query behaviors after auto-rebuild");
    assert_eq!(behaviors.len(), 1);
    assert_eq!(behaviors[0].behavior_id, "B-REBUILD-1");

    let events = reopened
        .index()
        .query_events(&EventFilter {
            goal_id: Some("GOAL-REBUILD-1".to_string()),
            ..Default::default()
        })
        .expect("query events after auto-rebuild");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_id, "EVT-0001");
}

// verifies: B-29645faa
#[test]
fn ro_store_open_recovers_after_failed_rebuild_and_concurrent_open() {
    let tmp = TempDir::new().expect("tempdir");
    let store = RoStore::open(tmp.path()).expect("init store");
    let b1 = BehaviorRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-REC-1".to_string(),
        outcome_id: "O-1".to_string(),
        supports: Vec::new(),
        statement: "Index rebuild recovers from corrupt failure and concurrent open".to_string(),
        status: BehaviorStatus::Active,
        applies_to: vec!["crates/ro-store/**".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-01T00:00:00Z".to_string(),
        updated_at: "2026-12-01T00:00:00Z".to_string(),
    };
    store.write_behavior(&b1).expect("write behavior");
    drop(store);

    let ro_dir = tmp.path().join(".ro");
    for suffix in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm"] {
        let p = ro_dir.join(suffix);
        if p.exists() {
            fs::remove_file(&p).expect("remove sqlite file");
        }
    }

    // 1. Corrupt goal.json triggers rebuild failure and must NOT leave a wedged empty SQLite DB.
    let bad_goal_dir = ro_dir.join("goals/G-BAD");
    fs::create_dir_all(&bad_goal_dir).expect("mkdir G-BAD");
    fs::write(bad_goal_dir.join("goal.json"), b"{not json").expect("write corrupt goal");
    assert!(
        RoStore::open(tmp.path()).is_err(),
        "open must fail on corrupt canonical goal"
    );

    // Fix the corrupt goal -> subsequent open rebuilds cleanly and surfaces B-REC-1.
    fs::remove_dir_all(&bad_goal_dir).expect("remove G-BAD");
    let recovered = RoStore::open(tmp.path()).expect("open recovers cleanly");
    let behaviors = recovered
        .index()
        .query_behaviors(&BehaviorFilter::default())
        .expect("query behaviors after recovery");
    assert_eq!(behaviors.len(), 1);
    assert_eq!(behaviors[0].behavior_id, "B-REC-1");
    drop(recovered);

    // 2. Concurrent RoStore::open on missing index serializes under .store.lock and returns complete index.
    for suffix in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm"] {
        let p = ro_dir.join(suffix);
        if p.exists() {
            fs::remove_file(&p).expect("remove sqlite file");
        }
    }
    let root = tmp.path();
    std::thread::scope(|s| {
        let mut handles = Vec::new();
        for _ in 0..4 {
            handles.push(s.spawn(move || {
                let s = RoStore::open(root).expect("concurrent open");
                let list = s
                    .index()
                    .query_behaviors(&BehaviorFilter::default())
                    .expect("query behaviors");
                assert_eq!(list.len(), 1);
                assert_eq!(list[0].behavior_id, "B-REC-1");
            }));
        }
        for h in handles {
            h.join().expect("thread join");
        }
    });
}

// verifies: B-74ab0d91
#[test]
fn multi_outcome_behavior_store_index_rebuild_and_validation() {
    let tmp = TempDir::new().expect("tempdir");
    let store = RoStore::open(tmp.path()).expect("open store");

    let multi = BehaviorRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-MULTI-1".to_string(),
        outcome_id: "O-1".to_string(),
        supports: vec!["O-1".to_string(), "O-2".to_string()],
        statement: "Covers both O-1 and O-2".to_string(),
        status: BehaviorStatus::Active,
        applies_to: vec!["crates/ro-store/src/**".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-03T00:00:00Z".to_string(),
        updated_at: "2026-12-03T00:00:00Z".to_string(),
    };
    let single = BehaviorRecord {
        schema_version: STORE_SCHEMA_VERSION.to_string(),
        behavior_id: "B-SINGLE-1".to_string(),
        outcome_id: "O-1".to_string(),
        supports: Vec::new(),
        statement: "Single outcome only".to_string(),
        status: BehaviorStatus::Active,
        applies_to: vec!["crates/ro-core/src/**".to_string()],
        last_acknowledged: None,
        created_at: "2026-12-03T00:00:00Z".to_string(),
        updated_at: "2026-12-03T00:00:00Z".to_string(),
    };
    store.write_behavior(&multi).expect("write multi");
    store.write_behavior(&single).expect("write single");

    // Backward-compatible serialization: single omits supports; multi retains supports.
    let single_raw =
        fs::read_to_string(store.ro_dir().join("behaviors/B-SINGLE-1.json")).expect("read single");
    assert!(!single_raw.contains("\"supports\""));
    let multi_raw =
        fs::read_to_string(store.ro_dir().join("behaviors/B-MULTI-1.json")).expect("read multi");
    assert!(multi_raw.contains("\"supports\""));

    let q_o1 = store
        .index()
        .query_behaviors(&BehaviorFilter {
            outcome_id: Some("O-1".to_string()),
            ..Default::default()
        })
        .expect("query O-1");
    assert_eq!(q_o1.len(), 2);

    let q_o2 = store
        .index()
        .query_behaviors(&BehaviorFilter {
            outcome_id: Some("O-2".to_string()),
            ..Default::default()
        })
        .expect("query O-2");
    assert_eq!(q_o2.len(), 1);
    assert_eq!(q_o2[0].behavior_id, "B-MULTI-1");
    assert_eq!(q_o2[0].supports, vec!["O-1", "O-2"]);

    // Auto-rebuild after deleting sqlite index preserves behavior_outcomes mapping.
    drop(store);
    for suffix in ["ro-index.sqlite", "ro-index.sqlite-wal", "ro-index.sqlite-shm"] {
        let p = tmp.path().join(".ro").join(suffix);
        if p.exists() {
            fs::remove_file(p).expect("remove sqlite");
        }
    }
    let reopened = RoStore::open(tmp.path()).expect("reopen rebuilt store");
    let rebuilt_o2 = reopened
        .index()
        .query_behaviors(&BehaviorFilter {
            outcome_id: Some("O-2".to_string()),
            ..Default::default()
        })
        .expect("query O-2 after rebuild");
    assert_eq!(rebuilt_o2.len(), 1);
    assert_eq!(rebuilt_o2[0].behavior_id, "B-MULTI-1");

    // Validation rejects duplicate, empty, or primary-missing supports lists.
    for bad_supports in [
        vec!["O-1".to_string(), "O-1".to_string()],
        vec!["O-1".to_string(), "".to_string()],
        vec!["O-2".to_string()],
    ] {
        let mut bad = multi.clone();
        bad.behavior_id = "B-BAD".to_string();
        bad.supports = bad_supports;
        assert_eq!(
            bad.validate().unwrap_err().code(),
            StoreErrorCode::SchemaViolation
        );
    }
}
