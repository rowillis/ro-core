use std::collections::BTreeMap;
use std::fs;
use std::sync::Mutex;

use ro_authority::clock::Clock;
use ro_authority::digest::{compute_action_digest, derive_repo_id_from_root_commit, host_trust_root_path};
use ro_authority::error::AuthorityError;
use ro_authority::keystore::{
    generate_nonce, sign_authority_policy, sign_person_token, sign_suite_session_token,
    EncryptedFileKeyStore, KeyStore, OsKeychainBackend, OsKeychainKeyStore,
};
use ro_authority::trust_root::{
    approval_nonces_path, approval_receipts_path, authority_history_path,
    authority_policy_mirror_path, read_approval_receipts, read_authority_history,
    read_consumed_nonces, AuthorityHistoryEntry, AuthorityHistoryEvent,
};
use ro_store::atomic::append_jsonl_event;
use ro_authority::tty::{
    parse_confirmation_response, ConinConfirmationReader, ConinConsoleBackend,
    NonInteractiveReader,
};
use ro_authority::verifier::{ApprovalRequest, ApprovalSubmission, AuthorityVerifier};
use ro_store::store::RoStore;
use suite_contracts::approval::{
    ApprovalErrorCode, ApprovalProof, ApprovalProofKind, ApprovalReceipt, AuthorityPolicy, SoDMode,
    SuiteSessionClaims,
};
use suite_contracts::CONTRACT_SCHEMA_VERSION;
use tempfile::TempDir;

struct TestClock {
    now: std::sync::atomic::AtomicU64,
}

impl TestClock {
    fn new(now: u64) -> Self {
        Self {
            now: std::sync::atomic::AtomicU64::new(now),
        }
    }

    fn set(&self, now: u64) {
        self.now.store(now, std::sync::atomic::Ordering::SeqCst);
    }
}

impl Clock for TestClock {
    fn now_unix_secs(&self) -> u64 {
        self.now.load(std::sync::atomic::Ordering::SeqCst)
    }
}

struct MockConinBackend {
    interactive: bool,
    response: String,
    captured_prompt: Mutex<Option<String>>,
}

impl MockConinBackend {
    fn new(interactive: bool, response: impl Into<String>) -> Self {
        Self {
            interactive,
            response: response.into(),
            captured_prompt: Mutex::new(None),
        }
    }
}

impl ConinConsoleBackend for MockConinBackend {
    fn is_interactive_console(&self) -> bool {
        self.interactive
    }

    fn prompt_and_read_line(&self, prompt: &str) -> Result<String, AuthorityError> {
        *self.captured_prompt.lock().unwrap() = Some(prompt.to_string());
        Ok(self.response.clone())
    }
}

struct MemoryKeychainBackend {
    secrets: Mutex<BTreeMap<(String, String), [u8; 32]>>,
}

impl MemoryKeychainBackend {
    fn new() -> Self {
        Self {
            secrets: Mutex::new(BTreeMap::new()),
        }
    }
}

impl OsKeychainBackend for MemoryKeychainBackend {
    fn store_secret(
        &self,
        service: &str,
        key_id: &str,
        secret_bytes: &[u8; 32],
    ) -> Result<(), AuthorityError> {
        self.secrets
            .lock()
            .unwrap()
            .insert((service.to_string(), key_id.to_string()), *secret_bytes);
        Ok(())
    }

    fn load_secret(&self, service: &str, key_id: &str) -> Result<[u8; 32], AuthorityError> {
        self.secrets
            .lock()
            .unwrap()
            .get(&(service.to_string(), key_id.to_string()))
            .copied()
            .ok_or_else(|| AuthorityError::KeyStore {
                detail: format!("keychain secret not found: {service}/{key_id}"),
            })
    }

    fn has_secret(&self, service: &str, key_id: &str) -> bool {
        self.secrets
            .lock()
            .unwrap()
            .contains_key(&(service.to_string(), key_id.to_string()))
    }
}

struct TestFixture {
    _workspace: TempDir,
    _home: TempDir,
    _keys: TempDir,
    store: RoStore,
    repo_id: String,
    home_dir: std::path::PathBuf,
    keystore: EncryptedFileKeyStore,
}

impl TestFixture {
    fn new() -> Self {
        let workspace = TempDir::new().unwrap();
        let home = TempDir::new().unwrap();
        let keys = TempDir::new().unwrap();
        let store = RoStore::open(workspace.path()).unwrap();
        let repo_id =
            derive_repo_id_from_root_commit("a4f0e0bab022f91f2a87603a899e007f0371e0de").unwrap();
        let home_dir = home.path().to_path_buf();
        let keystore = EncryptedFileKeyStore::new(keys.path(), "correct-horse-battery-staple");
        Self {
            _workspace: workspace,
            _home: home,
            _keys: keys,
            store,
            repo_id,
            home_dir,
            keystore,
        }
    }

    fn verifier<'a>(&'a self, clock: &'a dyn Clock) -> AuthorityVerifier<'a> {
        AuthorityVerifier::from_home_dir(&self.store, &self.repo_id, &self.home_dir, clock).unwrap()
    }

    fn build_regulated_policy(
        &self,
        approver_key_id: &str,
        approver_id: &str,
        approver_role: &str,
        issuer_key_id: &str,
        issuer_id: &str,
    ) -> AuthorityPolicy {
        let approver_pk = self.keystore.generate_key(approver_key_id).unwrap();
        let issuer_pk = self.keystore.generate_key(issuer_key_id).unwrap();

        let mut trusted_approver_keys = BTreeMap::new();
        trusted_approver_keys.insert(approver_id.to_string(), approver_pk);

        let mut trusted_suite_issuer_keys = BTreeMap::new();
        trusted_suite_issuer_keys.insert(issuer_id.to_string(), issuer_pk);

        let mut four_eyes_roles = BTreeMap::new();
        four_eyes_roles.insert(approver_id.to_string(), approver_role.to_string());

        let mut policy = AuthorityPolicy {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            repo_id: self.repo_id.clone(),
            sod_mode: SoDMode::Regulated,
            trusted_approver_keys,
            trusted_suite_issuer_keys,
            four_eyes_roles,
            policy_signature_hex: String::new(),
        };
        sign_authority_policy(&self.keystore, approver_key_id, &mut policy).unwrap();
        policy
    }
}

#[test]
fn sc0001_keystore_person_and_suite_tokens_forged_tampered_expired_and_replayed() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_100);
    let verifier = fx.verifier(&clock);

    // KeyStore encryption/loading + wrong passphrase rejection + OS keychain hook
    let policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    assert!(fx.keystore.has_key("bob-key"));
    let wrong_pass_store = EncryptedFileKeyStore::new(fx.keystore.root_dir(), "wrong-passphrase");
    assert!(wrong_pass_store.sign("bob-key", b"hello").is_err());

    let keychain_store = OsKeychainKeyStore::new("ro-authority-test", MemoryKeychainBackend::new());
    let kc_pk = keychain_store.generate_key("kc-approver").unwrap();
    assert!(keychain_store.has_key("kc-approver"));
    assert_eq!(keychain_store.public_key_hex("kc-approver").unwrap(), kc_pk);
    assert!(keychain_store.sign("kc-approver", b"payload").is_ok());

    verifier.enable_regulated(&policy, true).unwrap();

    let action_digest = compute_action_digest("goal.accept", "GOAL-0001", br#"{"goal":"GOAL-0001"}"#);
    let req = ApprovalRequest {
        actor: "alice".to_string(),
        actor_role: Some("engineer".to_string()),
        required_approver_role: Some("security_approver".to_string()),
        action_digest: action_digest.clone(),
        summary: "Accept GOAL-0001".to_string(),
    };

    // 1. Valid PersonSignedToken succeeds
    let nonce1 = generate_nonce();
    let person_token = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_500,
        &nonce1,
    )
    .unwrap();
    let receipt1 = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(person_token.clone())),
            &NonInteractiveReader,
        )
        .unwrap();
    assert_eq!(receipt1.proof_kind, ApprovalProofKind::PersonSignedToken);
    assert_eq!(receipt1.approver_id, "bob");
    assert_eq!(receipt1.nonce, nonce1);

    // 2. Reusing the exact same nonce fails with approval_token_replayed
    let replay_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(person_token.clone())),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(replay_err.code(), Some(ApprovalErrorCode::ApprovalTokenReplayed));

    // 3. Valid SuiteSessionToken succeeds
    let nonce2 = generate_nonce();
    let suite_token = sign_suite_session_token(
        &fx.keystore,
        "suite-issuer-key",
        SuiteSessionClaims {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            issuer_id: "ro-suite-prod".to_string(),
            approver_id: "bob".to_string(),
            role: "security_approver".to_string(),
            action_digest: action_digest.clone(),
            issued_at: 1_700_000_000,
            expires_at: 1_700_000_500,
            nonce: nonce2.clone(),
        },
    )
    .unwrap();
    let receipt2 = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::SuiteSession(suite_token.clone())),
            &NonInteractiveReader,
        )
        .unwrap();
    assert_eq!(receipt2.proof_kind, ApprovalProofKind::SuiteSessionToken);
    assert_eq!(receipt2.nonce, nonce2);

    // Replayed SuiteSessionToken fails with approval_token_replayed
    let suite_replay_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::SuiteSession(suite_token)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(
        suite_replay_err.code(),
        Some(ApprovalErrorCode::ApprovalTokenReplayed)
    );

    // 4. Forged signature fails with approval_token_invalid
    let mut forged = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_500,
        generate_nonce(),
    )
    .unwrap();
    forged.signature_hex = "00".repeat(64);
    let forged_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(forged)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(forged_err.code(), Some(ApprovalErrorCode::ApprovalTokenInvalid));

    // 5. Unknown key fails with approval_token_invalid
    let _rogue_pk = fx.keystore.generate_key("rogue-key").unwrap();
    let rogue_token = sign_person_token(
        &fx.keystore,
        "rogue-key",
        "rogue",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_500,
        generate_nonce(),
    )
    .unwrap();
    let unknown_key_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(rogue_token)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(
        unknown_key_err.code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // 6. Expired token fails with approval_token_expired
    let expired_token = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_050,
        generate_nonce(),
    )
    .unwrap();
    let expired_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(expired_token)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(expired_err.code(), Some(ApprovalErrorCode::ApprovalTokenExpired));

    // 7. Tampered `.ro/authority-policy.json` mirror fails with approval_token_invalid
    let mirror_path = authority_policy_mirror_path(fx.store.ro_dir());
    let mut tampered_mirror: AuthorityPolicy =
        serde_json::from_slice(&fs::read(&mirror_path).unwrap()).unwrap();
    tampered_mirror.sod_mode = SoDMode::Solo;
    fs::write(&mirror_path, serde_json::to_vec_pretty(&tampered_mirror).unwrap()).unwrap();

    let fresh_token = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_500,
        generate_nonce(),
    )
    .unwrap();
    let mirror_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(fresh_token)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(mirror_err.code(), Some(ApprovalErrorCode::ApprovalTokenInvalid));
}

#[test]
fn sc0002_solo_mode_live_posix_pty_conin_reader_and_non_tty_refusal() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_200);
    let verifier = fx.verifier(&clock);
    verifier.init_solo_baseline().unwrap();

    let action_digest = compute_action_digest("config.pin", "models.json", br#"{"sha256":"abc"}"#);
    let req = ApprovalRequest {
        actor: "agent/coder".to_string(),
        actor_role: None,
        required_approver_role: None,
        action_digest: action_digest.clone(),
        summary: "Pin models.json".to_string(),
    };

    // 1. Non-TTY / piped input without cryptographic token is refused with approval_out_of_band_required
    let non_tty_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::InteractiveTty {
                approver_id: "Rodney Willis".to_string(),
            },
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(
        non_tty_err.code(),
        Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
    );

    // Direct TtyInteractiveAck proof cannot bypass the TTY reader
    let direct_tty_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::TtyInteractiveAck {
                approver_id: "Rodney Willis".to_string(),
                ack_at: 1_700_000_200,
            }),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(
        direct_tty_err.code(),
        Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
    );

    // 2. Closed-form response parser rejects unrecognized input (rule 17)
    assert!(parse_confirmation_response("y", &action_digest));
    assert!(parse_confirmation_response("YES", &action_digest));
    assert!(parse_confirmation_response(
        &format!("yes {action_digest}"),
        &action_digest
    ));
    assert!(!parse_confirmation_response("maybe", &action_digest));
    assert!(!parse_confirmation_response("yes wrong-digest", &action_digest));
    assert!(!parse_confirmation_response("", &action_digest));

    // 3. Trait-abstracted CONIN$ confirmation reader accepts interactive bound confirmation and refuses non-console/unrecognized input
    let non_console = ConinConfirmationReader::new(MockConinBackend::new(false, "yes"));
    let conin_non_console_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::InteractiveTty {
                approver_id: "Rodney Willis".to_string(),
            },
            &non_console,
        )
        .unwrap_err();
    assert_eq!(
        conin_non_console_err.code(),
        Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
    );

    let conin_unrecognized =
        ConinConfirmationReader::new(MockConinBackend::new(true, "unexpected-form"));
    let conin_unrec_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::InteractiveTty {
                approver_id: "Rodney Willis".to_string(),
            },
            &conin_unrecognized,
        )
        .unwrap_err();
    assert_eq!(
        conin_unrec_err.code(),
        Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
    );

    let conin_backend = MockConinBackend::new(true, format!("yes {action_digest}"));
    let conin_ok = ConinConfirmationReader::new(conin_backend);
    let conin_receipt = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::InteractiveTty {
                approver_id: "Rodney Willis".to_string(),
            },
            &conin_ok,
        )
        .unwrap();
    assert_eq!(conin_receipt.proof_kind, ApprovalProofKind::TtyInteractiveAck);
    assert_eq!(conin_receipt.sod_mode, SoDMode::Solo);

    // 4. Live POSIX PTY fixture (on Unix)
    #[cfg(unix)]
    {
        use std::ffi::CStr;
        use std::io::{Read, Write};
        use std::os::fd::FromRawFd;
        use std::path::PathBuf;
        use std::thread;

        use ro_authority::tty::PosixTtyReader;

        // First verify a regular file (non-TTY) passed to PosixTtyReader is refused!
        let fake_pipe_file = fx._workspace.path().join("not-a-tty.txt");
        fs::write(&fake_pipe_file, "yes\n").unwrap();
        let fake_reader = PosixTtyReader::from_path(&fake_pipe_file);
        let not_tty_err = verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::InteractiveTty {
                    approver_id: "Rodney Willis".to_string(),
                },
                &fake_reader,
            )
            .unwrap_err();
        assert_eq!(
            not_tty_err.code(),
            Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
        );

        // Allocate a real POSIX PTY pair (master + slave)
        let (master_fd, slave_path) = unsafe {
            let master = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
            assert!(master >= 0, "posix_openpt failed");
            assert_eq!(libc::grantpt(master), 0, "grantpt failed");
            assert_eq!(libc::unlockpt(master), 0, "unlockpt failed");
            let name_ptr = libc::ptsname(master);
            assert!(!name_ptr.is_null(), "ptsname failed");
            let path = PathBuf::from(CStr::from_ptr(name_ptr).to_string_lossy().into_owned());
            (master, path)
        };

        let expected_digest = action_digest.clone();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let master_thread = thread::spawn(move || {
            let mut master_file = unsafe { fs::File::from_raw_fd(master_fd) };
            let mut buf = [0u8; 512];
            let n = master_file.read(&mut buf).unwrap();
            let prompt = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(
                prompt.contains(&expected_digest),
                "TTY prompt must display action_digest; got: {prompt}"
            );
            let reply = format!("yes {expected_digest}\n");
            master_file.write_all(reply.as_bytes()).unwrap();
            master_file.flush().unwrap();
            // Keep PTY master open until the slave finishes reading the line.
            let _ = done_rx.recv();
        });

        let pty_reader = PosixTtyReader::from_path(&slave_path);
        let pty_receipt = verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::InteractiveTty {
                    approver_id: "Rodney Willis".to_string(),
                },
                &pty_reader,
            )
            .unwrap();
        let _ = done_tx.send(());
        master_thread.join().unwrap();

        assert_eq!(pty_receipt.proof_kind, ApprovalProofKind::TtyInteractiveAck);
        assert_eq!(pty_receipt.action_digest, action_digest);
        assert_eq!(pty_receipt.approver_id, "Rodney Willis");
    }

    // 5. Live Windows Win32ConinBackend fails closed when no interactive console is attached
    #[cfg(windows)]
    {
        use ro_authority::tty::Win32ConinBackend;

        let win_backend = Win32ConinBackend;
        if !win_backend.is_interactive_console() {
            let win_reader = ConinConfirmationReader::new(win_backend);
            let win_err = verifier
                .verify_and_record(
                    &req,
                    ApprovalSubmission::InteractiveTty {
                        approver_id: "Rodney Willis".to_string(),
                    },
                    &win_reader,
                )
                .unwrap_err();
            assert_eq!(
                win_err.code(),
                Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
            );
        }
    }
}

#[test]
fn sc0003_regulated_mode_rejects_tty_fails_closed_on_missing_trust_root_enforces_sod_and_blocks_unauthorized_downgrade() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_300);
    let verifier = fx.verifier(&clock);

    let mut policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    let alice_pk = fx.keystore.generate_key("alice-key").unwrap();
    policy
        .trusted_approver_keys
        .insert("alice".to_string(), alice_pk);
    policy
        .four_eyes_roles
        .insert("alice".to_string(), "engineer".to_string());
    let charlie_pk = fx.keystore.generate_key("charlie-key").unwrap();
    policy
        .trusted_approver_keys
        .insert("charlie".to_string(), charlie_pk);
    policy
        .four_eyes_roles
        .insert("charlie".to_string(), "engineer".to_string());
    sign_authority_policy(&fx.keystore, "bob-key", &mut policy).unwrap();

    verifier.enable_regulated(&policy, true).unwrap();

    let action_digest = compute_action_digest("goal.accept", "GOAL-0002", br#"{"goal":"GOAL-0002"}"#);
    let req = ApprovalRequest {
        actor: "alice".to_string(),
        actor_role: Some("engineer".to_string()),
        required_approver_role: Some("security_approver".to_string()),
        action_digest: action_digest.clone(),
        summary: "Accept GOAL-0002".to_string(),
    };

    // 1. Regulated mode strictly rejects TTY-only confirmations
    let conin_ok = ConinConfirmationReader::new(MockConinBackend::new(true, "yes"));
    let tty_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::InteractiveTty {
                approver_id: "bob".to_string(),
            },
            &conin_ok,
        )
        .unwrap_err();
    assert_eq!(tty_err.code(), Some(ApprovalErrorCode::ApprovalOutOfBandRequired));

    // 2. Regulated mode enforces approved_by != actor (approval_self_forbidden)
    let self_token = sign_person_token(
        &fx.keystore,
        "alice-key",
        "alice",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    let self_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(self_token)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(self_err.code(), Some(ApprovalErrorCode::ApprovalSelfForbidden));

    // 3. Regulated mode enforces Four-Eyes persona/role separation (sod_four_eyes_violation)
    let same_role_token = sign_person_token(
        &fx.keystore,
        "charlie-key",
        "charlie",
        "engineer",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    let sod_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(same_role_token)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(sod_err.code(), Some(ApprovalErrorCode::SodFourEyesViolation));

    // 4. Refuses downgrade from Regulated to Solo or public-key modification without valid existing Regulated CON-01 proof
    let mut downgrade_policy = policy.clone();
    downgrade_policy.sod_mode = SoDMode::Solo;
    let unauth_downgrade_err = verifier
        .update_policy(
            &downgrade_policy,
            "alice",
            Some("engineer"),
            Some("security_approver"),
            None,
            true,
        )
        .unwrap_err();
    assert_eq!(
        unauth_downgrade_err.code(),
        Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
    );

    let mut key_mod_policy = policy.clone();
    let dave_pk = fx.keystore.generate_key("dave-key").unwrap();
    key_mod_policy
        .trusted_approver_keys
        .insert("dave".to_string(), dave_pk);
    let unauth_key_err = verifier
        .update_policy(
            &key_mod_policy,
            "alice",
            Some("engineer"),
            Some("security_approver"),
            None,
            true,
        )
        .unwrap_err();
    assert_eq!(
        unauth_key_err.code(),
        Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
    );

    // 5. Fails closed if host trust root ($HOME/.config/ro/authority/<repo-id>.json) is missing once Regulated is recorded
    let trust_root_file = host_trust_root_path(&fx.home_dir, &fx.repo_id).unwrap();
    assert!(trust_root_file.exists());
    let backup_bytes = fs::read(&trust_root_file).unwrap();
    fs::remove_file(&trust_root_file).unwrap();

    let valid_bob_token = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    let missing_root_err = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(valid_bob_token)),
            &NonInteractiveReader,
        )
        .unwrap_err();
    assert_eq!(
        missing_root_err.code(),
        Some(ApprovalErrorCode::ApprovalTrustRootMissing)
    );

    // Restore host trust root and verify authorized downgrade with valid existing Regulated CON-01 proof succeeds
    fs::write(&trust_root_file, backup_bytes).unwrap();
    sign_authority_policy(&fx.keystore, "bob-key", &mut downgrade_policy).unwrap();
    let downgrade_digest = AuthorityVerifier::policy_change_action_digest(&downgrade_policy).unwrap();
    let downgrade_proof = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &downgrade_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    let downgrade_receipt = verifier
        .update_policy(
            &downgrade_policy,
            "alice",
            Some("engineer"),
            Some("security_approver"),
            Some(ApprovalProof::PersonSigned(downgrade_proof)),
            true,
        )
        .unwrap()
        .expect("regulated downgrade must emit an ApprovalReceipt");
    assert_eq!(downgrade_receipt.sod_mode, SoDMode::Regulated);
    assert_eq!(verifier.load_effective_policy().unwrap().sod_mode, SoDMode::Solo);
    assert!(read_authority_history(fx.store.ro_dir()).unwrap().len() >= 2);
}

#[test]
fn sc0004_persists_nonces_and_immutable_receipts_and_leaves_state_untouched_on_refusal() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_400);
    let verifier = fx.verifier(&clock);

    let policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    verifier.enable_regulated(&policy, true).unwrap();

    let nonces_file = approval_nonces_path(fx.store.ro_dir());
    let receipts_file = approval_receipts_path(fx.store.ro_dir());
    let history_file = authority_history_path(fx.store.ro_dir());
    let initial_history = fs::read(&history_file).unwrap();

    let action_digest = compute_action_digest("mcp.commit", "STAGE-1", br#"{"diff":"ok"}"#);
    let req = ApprovalRequest {
        actor: "alice".to_string(),
        actor_role: Some("engineer".to_string()),
        required_approver_role: Some("security_approver".to_string()),
        action_digest: action_digest.clone(),
        summary: "Commit staged MCP diff".to_string(),
    };

    // Refusal leaves .ro/ untouched (no nonce file, no receipts file, unchanged history)
    let mut bad_token = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    bad_token.signature_hex = "ff".repeat(64);
    assert_eq!(
        verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::Proof(ApprovalProof::PersonSigned(bad_token)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );
    assert!(!nonces_file.exists());
    assert!(!receipts_file.exists());
    assert_eq!(fs::read(&history_file).unwrap(), initial_history);

    // Accepted confirmation records consumed nonce and immutable ApprovalReceipt via ro-store
    let nonce = generate_nonce();
    let good_token = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        &nonce,
    )
    .unwrap();
    let receipt = verifier
        .verify_and_record(
            &req,
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(good_token.clone())),
            &NonInteractiveReader,
        )
        .unwrap();

    let nonces = read_consumed_nonces(fx.store.ro_dir()).unwrap();
    assert_eq!(nonces.len(), 1);
    assert_eq!(nonces[0].nonce, nonce);
    assert_eq!(nonces[0].approver_id, "bob");
    assert_eq!(nonces[0].action_digest, action_digest);

    let receipts = read_approval_receipts(fx.store.ro_dir()).unwrap();
    assert_eq!(receipts.len(), 1);
    assert_eq!(receipts[0], receipt);

    let nonces_snapshot = fs::read(&nonces_file).unwrap();
    let receipts_snapshot = fs::read(&receipts_file).unwrap();

    // Subsequent refusal (replay) leaves canonical files byte-for-byte identical
    assert_eq!(
        verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::Proof(ApprovalProof::PersonSigned(good_token)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenReplayed)
    );
    assert_eq!(fs::read(&nonces_file).unwrap(), nonces_snapshot);
    assert_eq!(fs::read(&receipts_file).unwrap(), receipts_snapshot);
}

#[test]
fn sc0001_mismatched_action_digest_and_suite_session_token_refusals() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_100);
    let verifier = fx.verifier(&clock);

    let policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    verifier.enable_regulated(&policy, true).unwrap();

    let action_digest = compute_action_digest("goal.accept", "GOAL-0010", br#"{"goal":"GOAL-0010"}"#);
    let other_digest = compute_action_digest("goal.accept", "GOAL-9999", br#"{"goal":"GOAL-9999"}"#);
    let req = ApprovalRequest {
        actor: "alice".to_string(),
        actor_role: Some("engineer".to_string()),
        required_approver_role: Some("security_approver".to_string()),
        action_digest: action_digest.clone(),
        summary: "Accept GOAL-0010".to_string(),
    };

    // 1. PersonSignedToken with mismatched action_digest -> approval_token_invalid
    let wrong_digest_person = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &other_digest,
        1_700_000_000,
        1_700_000_500,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::Proof(ApprovalProof::PersonSigned(wrong_digest_person)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // 2. SuiteSessionToken with mismatched action_digest -> approval_token_invalid
    let wrong_digest_suite = sign_suite_session_token(
        &fx.keystore,
        "suite-issuer-key",
        SuiteSessionClaims {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            issuer_id: "ro-suite-prod".to_string(),
            approver_id: "bob".to_string(),
            role: "security_approver".to_string(),
            action_digest: other_digest,
            issued_at: 1_700_000_000,
            expires_at: 1_700_000_500,
            nonce: generate_nonce(),
        },
    )
    .unwrap();
    assert_eq!(
        verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::Proof(ApprovalProof::SuiteSession(wrong_digest_suite)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // 3. SuiteSessionToken with forged signature -> approval_token_invalid
    let mut forged_suite = sign_suite_session_token(
        &fx.keystore,
        "suite-issuer-key",
        SuiteSessionClaims {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            issuer_id: "ro-suite-prod".to_string(),
            approver_id: "bob".to_string(),
            role: "security_approver".to_string(),
            action_digest: action_digest.clone(),
            issued_at: 1_700_000_000,
            expires_at: 1_700_000_500,
            nonce: generate_nonce(),
        },
    )
    .unwrap();
    forged_suite.signature_hex = "ab".repeat(64);
    assert_eq!(
        verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::Proof(ApprovalProof::SuiteSession(forged_suite)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // 4. SuiteSessionToken with unknown issuer -> approval_token_invalid
    let _rogue_issuer_pk = fx.keystore.generate_key("rogue-issuer-key").unwrap();
    let unknown_issuer_suite = sign_suite_session_token(
        &fx.keystore,
        "rogue-issuer-key",
        SuiteSessionClaims {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            issuer_id: "ro-suite-untrusted".to_string(),
            approver_id: "bob".to_string(),
            role: "security_approver".to_string(),
            action_digest: action_digest.clone(),
            issued_at: 1_700_000_000,
            expires_at: 1_700_000_500,
            nonce: generate_nonce(),
        },
    )
    .unwrap();
    assert_eq!(
        verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::Proof(ApprovalProof::SuiteSession(unknown_issuer_suite)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // 5. Expired SuiteSessionToken -> approval_token_expired
    let expired_suite = sign_suite_session_token(
        &fx.keystore,
        "suite-issuer-key",
        SuiteSessionClaims {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            issuer_id: "ro-suite-prod".to_string(),
            approver_id: "bob".to_string(),
            role: "security_approver".to_string(),
            action_digest,
            issued_at: 1_700_000_000,
            expires_at: 1_700_000_050,
            nonce: generate_nonce(),
        },
    )
    .unwrap();
    assert_eq!(
        verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::Proof(ApprovalProof::SuiteSession(expired_suite)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenExpired)
    );
}

#[test]
fn sc0003_unreadable_trust_root_and_invalid_update_policy_proofs() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_300);
    let verifier = fx.verifier(&clock);

    let mut policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    let alice_pk = fx.keystore.generate_key("alice-key").unwrap();
    policy
        .trusted_approver_keys
        .insert("alice".to_string(), alice_pk);
    policy
        .four_eyes_roles
        .insert("alice".to_string(), "engineer".to_string());
    let charlie_pk = fx.keystore.generate_key("charlie-key").unwrap();
    policy
        .trusted_approver_keys
        .insert("charlie".to_string(), charlie_pk);
    policy
        .four_eyes_roles
        .insert("charlie".to_string(), "engineer".to_string());
    sign_authority_policy(&fx.keystore, "bob-key", &mut policy).unwrap();
    verifier.enable_regulated(&policy, true).unwrap();

    // 1. Unreadable host trust root returns approval_trust_root_missing
    let trust_root_file = host_trust_root_path(&fx.home_dir, &fx.repo_id).unwrap();
    let backup_bytes = fs::read(&trust_root_file).unwrap();
    fs::remove_file(&trust_root_file).unwrap();
    fs::create_dir(&trust_root_file).unwrap();
    assert_eq!(
        verifier.load_effective_policy().unwrap_err().code(),
        Some(ApprovalErrorCode::ApprovalTrustRootMissing)
    );
    fs::remove_dir(&trust_root_file).unwrap();
    fs::write(&trust_root_file, &backup_bytes).unwrap();

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if unsafe { libc::geteuid() } != 0 {
            fs::set_permissions(&trust_root_file, fs::Permissions::from_mode(0o000)).unwrap();
            assert_eq!(
                verifier.load_effective_policy().unwrap_err().code(),
                Some(ApprovalErrorCode::ApprovalTrustRootMissing)
            );
            fs::set_permissions(&trust_root_file, fs::Permissions::from_mode(0o600)).unwrap();
        }
    }

    // 2. update_policy refuses forged, TTY, self-approved, wrong-digest, non-enrolled-key, and same-role proofs
    let mut downgrade_policy = policy.clone();
    downgrade_policy.sod_mode = SoDMode::Solo;
    sign_authority_policy(&fx.keystore, "bob-key", &mut downgrade_policy).unwrap();
    let digest = AuthorityVerifier::policy_change_action_digest(&downgrade_policy).unwrap();

    // Forged signature
    let mut forged = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    forged.signature_hex = "11".repeat(64);
    assert_eq!(
        verifier
            .update_policy(
                &downgrade_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(forged)),
                true,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // TTY proof
    assert_eq!(
        verifier
            .update_policy(
                &downgrade_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::TtyInteractiveAck {
                    approver_id: "bob".to_string(),
                    ack_at: 1_700_000_300,
                }),
                true,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
    );

    // Self-approved proof
    let self_proof = sign_person_token(
        &fx.keystore,
        "alice-key",
        "alice",
        "engineer",
        &digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .update_policy(
                &downgrade_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(self_proof)),
                true,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalSelfForbidden)
    );

    // Wrong action_digest proof
    let wrong_digest_proof = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        compute_action_digest("authority.policy_update", &fx.repo_id, b"different"),
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .update_policy(
                &downgrade_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(wrong_digest_proof)),
                true,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // Non-enrolled key proof
    let _outsider_pk = fx.keystore.generate_key("outsider-key").unwrap();
    let outsider_proof = sign_person_token(
        &fx.keystore,
        "outsider-key",
        "outsider",
        "security_approver",
        &digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .update_policy(
                &downgrade_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(outsider_proof)),
                true,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // Same-role Four-Eyes violation proof
    let same_role_proof = sign_person_token(
        &fx.keystore,
        "charlie-key",
        "charlie",
        "engineer",
        &digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .update_policy(
                &downgrade_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(same_role_proof)),
                true,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::SodFourEyesViolation)
    );
}

#[test]
fn sc0003_enable_regulated_refuses_overwrite_and_rejects_unvalidated_downgrade_history() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_350);
    let verifier = fx.verifier(&clock);

    let policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    verifier.enable_regulated(&policy, true).unwrap();

    // 1. Even if in-repo .ro/authority-history.jsonl is deleted, enable_regulated must NOT overwrite
    // an existing Regulated host trust root without a CON-01 proof.
    let history_path = authority_history_path(fx.store.ro_dir());
    let saved_history = fs::read(&history_path).unwrap();
    fs::remove_file(&history_path).unwrap();

    let attacker_policy = fx.build_regulated_policy(
        "mallory-key",
        "mallory",
        "security_approver",
        "mallory-issuer-key",
        "ro-suite-mallory",
    );
    let overwrite_err = verifier
        .enable_regulated(&attacker_policy, true)
        .unwrap_err();
    assert_eq!(
        overwrite_err.code(),
        Some(ApprovalErrorCode::ApprovalOutOfBandRequired)
    );
    // Original host trust root remains intact
    let effective = verifier.load_effective_policy().unwrap();
    assert!(effective.trusted_approver_keys.contains_key("bob"));
    assert!(!effective.trusted_approver_keys.contains_key("mallory"));

    // Restore history and test forged DowngradedToSolo entries
    fs::write(&history_path, saved_history).unwrap();
    let forged_entries = vec![
        AuthorityHistoryEntry {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            entry_id: "AUTH-HIST-forged-empty".to_string(),
            repo_id: fx.repo_id.clone(),
            event: AuthorityHistoryEvent::DowngradedToSolo,
            sod_mode: SoDMode::Solo,
            policy_digest: "sha256:00".to_string(),
            recorded_at: 1_700_000_351,
            receipt_id: Some(String::new()),
            signature_hex: None,
            policy_snapshot: None,
            authorization_proof: None,
        },
        AuthorityHistoryEntry {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            entry_id: "AUTH-HIST-forged-missing-rcpt".to_string(),
            repo_id: fx.repo_id.clone(),
            event: AuthorityHistoryEvent::DowngradedToSolo,
            sod_mode: SoDMode::Solo,
            policy_digest: "sha256:00".to_string(),
            recorded_at: 1_700_000_352,
            receipt_id: Some("RCPT-does-not-exist".to_string()),
            signature_hex: None,
            policy_snapshot: None,
            authorization_proof: None,
        },
        AuthorityHistoryEntry {
            schema_version: "99.9".to_string(),
            entry_id: "AUTH-HIST-forged-schema".to_string(),
            repo_id: fx.repo_id.clone(),
            event: AuthorityHistoryEvent::DowngradedToSolo,
            sod_mode: SoDMode::Solo,
            policy_digest: "sha256:00".to_string(),
            recorded_at: 1_700_000_353,
            receipt_id: Some("RCPT-fake-schema".to_string()),
            signature_hex: None,
            policy_snapshot: None,
            authorization_proof: None,
        },
        AuthorityHistoryEntry {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            entry_id: "AUTH-HIST-forged-repo".to_string(),
            repo_id: "other-repo-id".to_string(),
            event: AuthorityHistoryEvent::DowngradedToSolo,
            sod_mode: SoDMode::Solo,
            policy_digest: "sha256:00".to_string(),
            recorded_at: 1_700_000_354,
            receipt_id: Some("RCPT-fake-repo".to_string()),
            signature_hex: None,
            policy_snapshot: None,
            authorization_proof: None,
        },
    ];
    for entry in forged_entries {
        append_jsonl_event(&history_path, &entry).unwrap();
    }

    // Removing the host trust root must STILL fail closed with approval_trust_root_missing
    let trust_root_file = host_trust_root_path(&fx.home_dir, &fx.repo_id).unwrap();
    fs::remove_file(&trust_root_file).unwrap();
    assert_eq!(
        verifier.load_effective_policy().unwrap_err().code(),
        Some(ApprovalErrorCode::ApprovalTrustRootMissing)
    );
}

#[test]
fn sc0003_sc0004_update_policy_atomic_trust_root_ordering_key_rotation_and_mirror_cleanup() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_400);
    let verifier = fx.verifier(&clock);

    let policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    verifier.enable_regulated(&policy, true).unwrap();

    // 1. Rotating out bob-key and signing new_policy ONLY with removed bob-key must be rejected
    // so load_effective_policy is never bricked.
    let mut rotated_policy = policy.clone();
    let dave_pk = fx.keystore.generate_key("dave-key").unwrap();
    rotated_policy.trusted_approver_keys.clear();
    rotated_policy
        .trusted_approver_keys
        .insert("dave".to_string(), dave_pk);
    rotated_policy.trusted_suite_issuer_keys.clear();
    rotated_policy.four_eyes_roles.clear();
    rotated_policy
        .four_eyes_roles
        .insert("dave".to_string(), "security_approver".to_string());
    // Sign with old key (bob-key) that is no longer in rotated_policy
    sign_authority_policy(&fx.keystore, "bob-key", &mut rotated_policy).unwrap();

    let bad_rot_digest = AuthorityVerifier::policy_change_action_digest(&rotated_policy).unwrap();
    let bad_rot_proof = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &bad_rot_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .update_policy(
                &rotated_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(bad_rot_proof)),
                true,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );
    assert!(!approval_nonces_path(fx.store.ro_dir()).exists());
    assert!(!approval_receipts_path(fx.store.ro_dir()).exists());

    // 2. If write_host_trust_root fails during update_policy, .ro/ nonces and receipts must remain untouched
    sign_authority_policy(&fx.keystore, "dave-key", &mut rotated_policy).unwrap();
    let rot_digest = AuthorityVerifier::policy_change_action_digest(&rotated_policy).unwrap();
    let rot_proof = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &rot_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if unsafe { libc::geteuid() } != 0 {
            let trust_root_file = host_trust_root_path(&fx.home_dir, &fx.repo_id).unwrap();
            let trust_root_parent = trust_root_file.parent().unwrap().to_path_buf();
            // Make parent dir read-only so atomic_write_json cannot create temp file in parent
            fs::set_permissions(&trust_root_parent, fs::Permissions::from_mode(0o500)).unwrap();
            let write_fail = verifier.update_policy(
                &rotated_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(rot_proof.clone())),
                true,
            );
            fs::set_permissions(&trust_root_parent, fs::Permissions::from_mode(0o700)).unwrap();
            assert!(write_fail.is_err(), "expected trust root write failure");
            assert!(
                !approval_nonces_path(fx.store.ro_dir()).exists(),
                "nonce file must not be mutated when write_host_trust_root fails"
            );
            assert!(
                !approval_receipts_path(fx.store.ro_dir()).exists(),
                "receipt file must not be mutated when write_host_trust_root fails"
            );
        }
    }

    // 3. Valid key rotation signed by the new key with write_in_repo_mirror = false
    // must remove any stale .ro/authority-policy.json mirror and succeed on subsequent load_effective_policy.
    assert!(authority_policy_mirror_path(fx.store.ro_dir()).exists());
    let receipt = verifier
        .update_policy(
            &rotated_policy,
            "alice",
            Some("engineer"),
            Some("security_approver"),
            Some(ApprovalProof::PersonSigned(rot_proof)),
            false,
        )
        .unwrap()
        .expect("regulated update must emit receipt");
    assert_eq!(receipt.sod_mode, SoDMode::Regulated);
    assert!(
        !authority_policy_mirror_path(fx.store.ro_dir()).exists(),
        "stale mirror must be removed when write_in_repo_mirror is false"
    );
    let loaded = verifier.load_effective_policy().unwrap();
    assert!(loaded.trusted_approver_keys.contains_key("dave"));
    assert!(!loaded.trusted_approver_keys.contains_key("bob"));
}

#[test]
fn sc0003_regulated_untrimmed_actor_and_unbound_approver_role_rejected() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_500);
    let verifier = fx.verifier(&clock);

    let mut policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    let alice_pk = fx.keystore.generate_key("alice-key").unwrap();
    policy
        .trusted_approver_keys
        .insert("alice".to_string(), alice_pk);
    policy
        .four_eyes_roles
        .insert("alice".to_string(), "engineer".to_string());
    let charlie_pk = fx.keystore.generate_key("charlie-key").unwrap();
    policy
        .trusted_approver_keys
        .insert("charlie".to_string(), charlie_pk);
    policy
        .four_eyes_roles
        .insert("charlie".to_string(), "engineer".to_string());
    // Eve has a trusted key but NO entry in four_eyes_roles
    let eve_pk = fx.keystore.generate_key("eve-key").unwrap();
    policy
        .trusted_approver_keys
        .insert("eve".to_string(), eve_pk);
    sign_authority_policy(&fx.keystore, "bob-key", &mut policy).unwrap();
    verifier.enable_regulated(&policy, true).unwrap();

    let action_digest = compute_action_digest("goal.accept", "GOAL-0020", br#"{"goal":"GOAL-0020"}"#);

    // 1. Untrimmed actor with self-approval cannot bypass approval_self_forbidden
    let untrimmed_self_req = ApprovalRequest {
        actor: " alice ".to_string(),
        actor_role: Some("engineer".to_string()),
        required_approver_role: Some("security_approver".to_string()),
        action_digest: action_digest.clone(),
        summary: "Self approval whitespace bypass attempt".to_string(),
    };
    let alice_token = sign_person_token(
        &fx.keystore,
        "alice-key",
        "alice",
        "engineer",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .verify_and_record(
                &untrimmed_self_req,
                ApprovalSubmission::Proof(ApprovalProof::PersonSigned(alice_token)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalSelfForbidden)
    );

    // 2. Untrimmed actor with policy-bound same-role approver cannot bypass sod_four_eyes_violation
    let untrimmed_no_actor_role_req = ApprovalRequest {
        actor: " alice\n".to_string(),
        actor_role: None,
        required_approver_role: None,
        action_digest: action_digest.clone(),
        summary: "Policy actor role whitespace bypass attempt".to_string(),
    };
    let charlie_token = sign_person_token(
        &fx.keystore,
        "charlie-key",
        "charlie",
        "engineer",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .verify_and_record(
                &untrimmed_no_actor_role_req,
                ApprovalSubmission::Proof(ApprovalProof::PersonSigned(charlie_token)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::SodFourEyesViolation)
    );

    // 3. Untrimmed actor with valid distinct approver is still rejected as invalid
    let bob_token = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .verify_and_record(
                &untrimmed_self_req,
                ApprovalSubmission::Proof(ApprovalProof::PersonSigned(bob_token)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTokenInvalid)
    );

    // 4. Approver absent from non-empty policy.four_eyes_roles cannot self-assert a role
    let clean_req = ApprovalRequest {
        actor: "alice".to_string(),
        actor_role: Some("engineer".to_string()),
        required_approver_role: Some("security_approver".to_string()),
        action_digest: action_digest.clone(),
        summary: "Unbound approver role self-assertion attempt".to_string(),
    };
    let eve_token = sign_person_token(
        &fx.keystore,
        "eve-key",
        "eve",
        "security_approver",
        &action_digest,
        1_700_000_000,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    assert_eq!(
        verifier
            .verify_and_record(
                &clean_req,
                ApprovalSubmission::Proof(ApprovalProof::PersonSigned(eve_token)),
                &NonInteractiveReader,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::SodFourEyesViolation)
    );
}

#[test]
fn sc0003_forged_receipt_and_downgrade_cannot_clear_regulated_lock() {
    let fx = TestFixture::new();
    let clock = TestClock::new(1_700_000_600);
    let verifier = fx.verifier(&clock);

    let policy = fx.build_regulated_policy(
        "bob-key",
        "bob",
        "security_approver",
        "suite-issuer-key",
        "ro-suite-prod",
    );
    // Enable without in-repo mirror so a lock bypass would fall all the way through to Solo.
    verifier.enable_regulated(&policy, false).unwrap();

    // 1. Attacker appends a well-formed unsigned ApprovalReceipt plus a matching DowngradedToSolo
    // history entry directly into `.ro/` without possessing any Regulated signing key.
    let mut forged_solo_policy = policy.clone();
    forged_solo_policy.sod_mode = SoDMode::Solo;
    let forged_solo_digest =
        ro_authority::trust_root::canonical_policy_digest(&forged_solo_policy).unwrap();
    let forged_action_digest =
        AuthorityVerifier::policy_change_action_digest(&forged_solo_policy).unwrap();

    let forged_receipt_id = "RCPT-forged0123456789".to_string();
    let forged_receipt = ApprovalReceipt {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        receipt_id: forged_receipt_id.clone(),
        actor: "alice".to_string(),
        approver_id: "bob".to_string(),
        role: "security_approver".to_string(),
        proof_kind: ApprovalProofKind::PersonSignedToken,
        action_digest: forged_action_digest.clone(),
        issued_at: 1_700_000_500,
        expires_at: 1_700_000_900,
        verified_at: 1_700_000_600,
        sod_mode: SoDMode::Regulated,
        nonce: generate_nonce(),
    };
    append_jsonl_event(&approval_receipts_path(fx.store.ro_dir()), &forged_receipt).unwrap();

    let forged_downgrade = AuthorityHistoryEntry {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        entry_id: "AUTH-HIST-forged-downgrade".to_string(),
        repo_id: fx.repo_id.clone(),
        event: AuthorityHistoryEvent::DowngradedToSolo,
        sod_mode: SoDMode::Solo,
        policy_digest: forged_solo_digest.clone(),
        recorded_at: 1_700_000_601,
        receipt_id: Some(forged_receipt_id),
        signature_hex: None,
        policy_snapshot: Some(forged_solo_policy.clone()),
        authorization_proof: None,
    };
    append_jsonl_event(
        &authority_history_path(fx.store.ro_dir()),
        &forged_downgrade,
    )
    .unwrap();

    // 2. Attacker also appends a forged RegulatedEnabled with their own key, followed by a
    // DowngradedToSolo signed by that attacker key. Because the Regulated lock is already active,
    // duplicate RegulatedEnabled must not hijack active keys and the downgrade must be ignored.
    let attacker_policy = fx.build_regulated_policy(
        "mallory-key",
        "mallory",
        "security_approver",
        "mallory-issuer-key",
        "ro-suite-mallory",
    );
    let attacker_digest =
        ro_authority::trust_root::canonical_policy_digest(&attacker_policy).unwrap();
    append_jsonl_event(
        &authority_history_path(fx.store.ro_dir()),
        &AuthorityHistoryEntry {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            entry_id: "AUTH-HIST-forged-reg-hijack".to_string(),
            repo_id: fx.repo_id.clone(),
            event: AuthorityHistoryEvent::RegulatedEnabled,
            sod_mode: SoDMode::Regulated,
            policy_digest: attacker_digest,
            recorded_at: 1_700_000_602,
            receipt_id: None,
            signature_hex: Some(attacker_policy.policy_signature_hex.clone()),
            policy_snapshot: Some(attacker_policy.clone()),
            authorization_proof: None,
        },
    )
    .unwrap();

    let attacker_nonce = generate_nonce();
    let attacker_proof = sign_person_token(
        &fx.keystore,
        "mallory-key",
        "mallory",
        "security_approver",
        &forged_action_digest,
        1_700_000_500,
        1_700_000_900,
        &attacker_nonce,
    )
    .unwrap();
    let attacker_receipt_id = "RCPT-attacker987654321".to_string();
    append_jsonl_event(
        &approval_receipts_path(fx.store.ro_dir()),
        &ApprovalReceipt {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            receipt_id: attacker_receipt_id.clone(),
            actor: "alice".to_string(),
            approver_id: "mallory".to_string(),
            role: "security_approver".to_string(),
            proof_kind: ApprovalProofKind::PersonSignedToken,
            action_digest: forged_action_digest,
            issued_at: 1_700_000_500,
            expires_at: 1_700_000_900,
            verified_at: 1_700_000_603,
            sod_mode: SoDMode::Regulated,
            nonce: attacker_nonce,
        },
    )
    .unwrap();
    append_jsonl_event(
        &authority_history_path(fx.store.ro_dir()),
        &AuthorityHistoryEntry {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            entry_id: "AUTH-HIST-forged-signed-downgrade".to_string(),
            repo_id: fx.repo_id.clone(),
            event: AuthorityHistoryEvent::DowngradedToSolo,
            sod_mode: SoDMode::Solo,
            policy_digest: forged_solo_digest,
            recorded_at: 1_700_000_603,
            receipt_id: Some(attacker_receipt_id),
            signature_hex: None,
            policy_snapshot: Some(forged_solo_policy),
            authorization_proof: Some(ApprovalProof::PersonSigned(attacker_proof)),
        },
    )
    .unwrap();

    // Removing the host trust root must STILL fail closed with approval_trust_root_missing
    // and refuse TTY-only approval rather than falling back to Solo.
    let trust_root_file = host_trust_root_path(&fx.home_dir, &fx.repo_id).unwrap();
    let backup_trust_root = fs::read(&trust_root_file).unwrap();
    fs::remove_file(&trust_root_file).unwrap();

    assert_eq!(
        verifier.load_effective_policy().unwrap_err().code(),
        Some(ApprovalErrorCode::ApprovalTrustRootMissing)
    );

    let action_digest = compute_action_digest("goal.accept", "GOAL-0099", br#"{"goal":"GOAL-0099"}"#);
    let req = ApprovalRequest {
        actor: "agent/coder".to_string(),
        actor_role: None,
        required_approver_role: None,
        action_digest: action_digest.clone(),
        summary: "Attempt TTY bypass after forged downgrade".to_string(),
    };
    let conin_ok = ConinConfirmationReader::new(MockConinBackend::new(
        true,
        format!("yes {action_digest}"),
    ));
    assert_eq!(
        verifier
            .verify_and_record(
                &req,
                ApprovalSubmission::InteractiveTty {
                    approver_id: "attacker".to_string(),
                },
                &conin_ok,
            )
            .unwrap_err()
            .code(),
        Some(ApprovalErrorCode::ApprovalTrustRootMissing)
    );

    // 3. Restoring the trust root and performing a legitimate key rotation followed by a
    // legitimate downgrade signed by the rotated key succeeds and clears the Regulated lock.
    fs::write(&trust_root_file, backup_trust_root).unwrap();
    let mut rotated_policy = policy.clone();
    let dave_pk = fx.keystore.generate_key("dave-key").unwrap();
    rotated_policy.trusted_approver_keys.clear();
    rotated_policy
        .trusted_approver_keys
        .insert("dave".to_string(), dave_pk);
    rotated_policy.trusted_suite_issuer_keys.clear();
    rotated_policy.four_eyes_roles.clear();
    rotated_policy
        .four_eyes_roles
        .insert("dave".to_string(), "security_approver".to_string());
    sign_authority_policy(&fx.keystore, "dave-key", &mut rotated_policy).unwrap();

    let rot_digest = AuthorityVerifier::policy_change_action_digest(&rotated_policy).unwrap();
    let rot_proof = sign_person_token(
        &fx.keystore,
        "bob-key",
        "bob",
        "security_approver",
        &rot_digest,
        1_700_000_500,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    verifier
        .update_policy(
            &rotated_policy,
            "alice",
            Some("engineer"),
            Some("security_approver"),
            Some(ApprovalProof::PersonSigned(rot_proof)),
            false,
        )
        .unwrap();

    let mut legitimate_solo = rotated_policy.clone();
    legitimate_solo.sod_mode = SoDMode::Solo;
    sign_authority_policy(&fx.keystore, "dave-key", &mut legitimate_solo).unwrap();
    let down_digest = AuthorityVerifier::policy_change_action_digest(&legitimate_solo).unwrap();
    let down_proof = sign_person_token(
        &fx.keystore,
        "dave-key",
        "dave",
        "security_approver",
        &down_digest,
        1_700_000_500,
        1_700_000_900,
        generate_nonce(),
    )
    .unwrap();
    verifier
        .update_policy(
            &legitimate_solo,
            "alice",
            Some("engineer"),
            Some("security_approver"),
            Some(ApprovalProof::PersonSigned(down_proof)),
            false,
        )
        .unwrap();

    assert_eq!(
        verifier.load_effective_policy().unwrap().sod_mode,
        SoDMode::Solo
    );
}

#[test]
fn sc0003_replayed_downgrade_and_policy_rollback_cannot_clear_regulated_lock() {
    // Scenario 1: Replaying an earlier DowngradedToSolo entry (exact copy, reused signed proof
    // with forged receipt, or backdated recorded_at) after re-enabling Regulated must NOT clear
    // the Regulated lock.
    {
        let fx = TestFixture::new();
        let clock = TestClock::new(1_700_000_700);
        let verifier = fx.verifier(&clock);

        let policy = fx.build_regulated_policy(
            "bob-key",
            "bob",
            "security_approver",
            "suite-issuer-key",
            "ro-suite-prod",
        );
        verifier.enable_regulated(&policy, false).unwrap();

        // Legitimate Regulated -> Solo downgrade at t=710 (token valid until t=1500)
        clock.set(1_700_000_710);
        let mut solo_policy = policy.clone();
        solo_policy.sod_mode = SoDMode::Solo;
        sign_authority_policy(&fx.keystore, "bob-key", &mut solo_policy).unwrap();
        let down_digest = AuthorityVerifier::policy_change_action_digest(&solo_policy).unwrap();
        let down_nonce = generate_nonce();
        let down_proof = sign_person_token(
            &fx.keystore,
            "bob-key",
            "bob",
            "security_approver",
            &down_digest,
            1_700_000_700,
            1_700_001_500,
            &down_nonce,
        )
        .unwrap();
        let down_receipt = verifier
            .update_policy(
                &solo_policy,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(down_proof.clone())),
                false,
            )
            .unwrap()
            .expect("legitimate downgrade must emit ApprovalReceipt");

        let history_after_downgrade = read_authority_history(fx.store.ro_dir()).unwrap();
        let prior_downgrade_entry = history_after_downgrade
            .iter()
            .find(|e| e.event == AuthorityHistoryEvent::DowngradedToSolo)
            .cloned()
            .expect("DowngradedToSolo entry must exist");

        // Re-enable Regulated at t=720
        clock.set(1_700_000_720);
        verifier.enable_regulated(&policy, false).unwrap();

        // Attack 1a: Replay exact copy of prior DowngradedToSolo entry
        append_jsonl_event(
            &authority_history_path(fx.store.ro_dir()),
            &prior_downgrade_entry,
        )
        .unwrap();

        // Attack 1b: Reuse signed authorization_proof (same nonce) with a forged receipt and
        // monotonic recorded_at=730
        let forged_replay_receipt_id = "RCPT-forgedreplay0001".to_string();
        let mut forged_replay_receipt = down_receipt.clone();
        forged_replay_receipt.receipt_id = forged_replay_receipt_id.clone();
        forged_replay_receipt.verified_at = 1_700_000_730;
        append_jsonl_event(
            &approval_receipts_path(fx.store.ro_dir()),
            &forged_replay_receipt,
        )
        .unwrap();

        let mut replayed_with_forged_receipt = prior_downgrade_entry.clone();
        replayed_with_forged_receipt.entry_id = "AUTH-HIST-replayed-forged-rcpt".to_string();
        replayed_with_forged_receipt.recorded_at = 1_700_000_730;
        replayed_with_forged_receipt.receipt_id = Some(forged_replay_receipt_id);
        append_jsonl_event(
            &authority_history_path(fx.store.ro_dir()),
            &replayed_with_forged_receipt,
        )
        .unwrap();

        // Attack 1c: Backdated recorded_at (715 < 720) with a fresh-nonce token that expired at 715
        let expired_nonce = generate_nonce();
        let expired_proof = sign_person_token(
            &fx.keystore,
            "bob-key",
            "bob",
            "security_approver",
            &down_digest,
            1_700_000_700,
            1_700_000_715,
            &expired_nonce,
        )
        .unwrap();
        let backdated_rcpt_id = "RCPT-backdated000001".to_string();
        append_jsonl_event(
            &approval_receipts_path(fx.store.ro_dir()),
            &ApprovalReceipt {
                schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
                receipt_id: backdated_rcpt_id.clone(),
                actor: "alice".to_string(),
                approver_id: "bob".to_string(),
                role: "security_approver".to_string(),
                proof_kind: ApprovalProofKind::PersonSignedToken,
                action_digest: down_digest,
                issued_at: 1_700_000_700,
                expires_at: 1_700_000_715,
                verified_at: 1_700_000_715,
                sod_mode: SoDMode::Regulated,
                nonce: expired_nonce,
            },
        )
        .unwrap();
        let mut backdated_entry = prior_downgrade_entry;
        backdated_entry.entry_id = "AUTH-HIST-backdated-downgrade".to_string();
        backdated_entry.recorded_at = 1_700_000_715;
        backdated_entry.receipt_id = Some(backdated_rcpt_id);
        backdated_entry.authorization_proof = Some(ApprovalProof::PersonSigned(expired_proof));
        append_jsonl_event(&authority_history_path(fx.store.ro_dir()), &backdated_entry).unwrap();

        // Removing the host trust root must STILL fail closed with approval_trust_root_missing
        let trust_root_file = host_trust_root_path(&fx.home_dir, &fx.repo_id).unwrap();
        fs::remove_file(&trust_root_file).unwrap();
        assert_eq!(
            verifier.load_effective_policy().unwrap_err().code(),
            Some(ApprovalErrorCode::ApprovalTrustRootMissing)
        );
    }

    // Scenario 2: Replaying an earlier PolicyUpdated entry that enrolled key C after key C was
    // revoked must NOT roll back active_regulated_policy to re-enroll C.
    {
        let fx = TestFixture::new();
        let clock = TestClock::new(1_700_000_800);
        let verifier = fx.verifier(&clock);

        let policy_bob = fx.build_regulated_policy(
            "bob-key",
            "bob",
            "security_approver",
            "suite-issuer-key",
            "ro-suite-prod",
        );
        verifier.enable_regulated(&policy_bob, false).unwrap();

        // PolicyUpdated #1 at t=810: enroll Charlie's key C
        clock.set(1_700_000_810);
        let charlie_pk = fx.keystore.generate_key("charlie-key").unwrap();
        let mut policy_with_charlie = policy_bob.clone();
        policy_with_charlie
            .trusted_approver_keys
            .insert("charlie".to_string(), charlie_pk);
        policy_with_charlie
            .four_eyes_roles
            .insert("charlie".to_string(), "security_approver".to_string());
        sign_authority_policy(&fx.keystore, "bob-key", &mut policy_with_charlie).unwrap();

        let enroll_digest =
            AuthorityVerifier::policy_change_action_digest(&policy_with_charlie).unwrap();
        let enroll_proof = sign_person_token(
            &fx.keystore,
            "bob-key",
            "bob",
            "security_approver",
            &enroll_digest,
            1_700_000_800,
            1_700_001_500,
            generate_nonce(),
        )
        .unwrap();
        let enroll_receipt = verifier
            .update_policy(
                &policy_with_charlie,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(enroll_proof)),
                false,
            )
            .unwrap()
            .expect("PolicyUpdated enrolling Charlie must emit ApprovalReceipt");

        let enroll_entry = read_authority_history(fx.store.ro_dir())
            .unwrap()
            .into_iter()
            .find(|e| e.event == AuthorityHistoryEvent::PolicyUpdated)
            .expect("PolicyUpdated enrolling Charlie must exist");

        // PolicyUpdated #2 at t=820: revoke Charlie's key C
        clock.set(1_700_000_820);
        let revoke_digest = AuthorityVerifier::policy_change_action_digest(&policy_bob).unwrap();
        let revoke_proof = sign_person_token(
            &fx.keystore,
            "bob-key",
            "bob",
            "security_approver",
            &revoke_digest,
            1_700_000_800,
            1_700_001_500,
            generate_nonce(),
        )
        .unwrap();
        verifier
            .update_policy(
                &policy_bob,
                "alice",
                Some("engineer"),
                Some("security_approver"),
                Some(ApprovalProof::PersonSigned(revoke_proof)),
                false,
            )
            .unwrap()
            .expect("PolicyUpdated revoking Charlie must emit ApprovalReceipt");

        // Attack 2a: Replay exact PolicyUpdated #1 entry to roll back revocation of Charlie
        append_jsonl_event(&authority_history_path(fx.store.ro_dir()), &enroll_entry).unwrap();

        // Attack 2b: Replay PolicyUpdated #1 with forged receipt and monotonic recorded_at=830
        let forged_rollback_rcpt_id = "RCPT-forgedrollback01".to_string();
        let mut forged_rollback_rcpt = enroll_receipt;
        forged_rollback_rcpt.receipt_id = forged_rollback_rcpt_id.clone();
        forged_rollback_rcpt.verified_at = 1_700_000_830;
        append_jsonl_event(
            &approval_receipts_path(fx.store.ro_dir()),
            &forged_rollback_rcpt,
        )
        .unwrap();

        let mut rollback_entry = enroll_entry;
        rollback_entry.entry_id = "AUTH-HIST-rollback-forged-rcpt".to_string();
        rollback_entry.recorded_at = 1_700_000_830;
        rollback_entry.receipt_id = Some(forged_rollback_rcpt_id);
        append_jsonl_event(&authority_history_path(fx.store.ro_dir()), &rollback_entry).unwrap();

        // Now revoked key Charlie signs a DowngradedToSolo entry at t=840
        let mut solo_by_charlie = policy_with_charlie.clone();
        solo_by_charlie.sod_mode = SoDMode::Solo;
        let solo_digest = ro_authority::trust_root::canonical_policy_digest(&solo_by_charlie).unwrap();
        let charlie_down_digest =
            AuthorityVerifier::policy_change_action_digest(&solo_by_charlie).unwrap();
        let charlie_nonce = generate_nonce();
        let charlie_proof = sign_person_token(
            &fx.keystore,
            "charlie-key",
            "charlie",
            "security_approver",
            &charlie_down_digest,
            1_700_000_800,
            1_700_001_500,
            &charlie_nonce,
        )
        .unwrap();
        let charlie_rcpt_id = "RCPT-charlierevoked01".to_string();
        append_jsonl_event(
            &approval_receipts_path(fx.store.ro_dir()),
            &ApprovalReceipt {
                schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
                receipt_id: charlie_rcpt_id.clone(),
                actor: "alice".to_string(),
                approver_id: "charlie".to_string(),
                role: "security_approver".to_string(),
                proof_kind: ApprovalProofKind::PersonSignedToken,
                action_digest: charlie_down_digest,
                issued_at: 1_700_000_800,
                expires_at: 1_700_001_500,
                verified_at: 1_700_000_840,
                sod_mode: SoDMode::Regulated,
                nonce: charlie_nonce,
            },
        )
        .unwrap();
        append_jsonl_event(
            &authority_history_path(fx.store.ro_dir()),
            &AuthorityHistoryEntry {
                schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
                entry_id: "AUTH-HIST-charlie-revoked-down".to_string(),
                repo_id: fx.repo_id.clone(),
                event: AuthorityHistoryEvent::DowngradedToSolo,
                sod_mode: SoDMode::Solo,
                policy_digest: solo_digest,
                recorded_at: 1_700_000_840,
                receipt_id: Some(charlie_rcpt_id),
                signature_hex: None,
                policy_snapshot: Some(solo_by_charlie),
                authorization_proof: Some(ApprovalProof::PersonSigned(charlie_proof)),
            },
        )
        .unwrap();

        // Removing the host trust root must STILL fail closed with approval_trust_root_missing
        let trust_root_file = host_trust_root_path(&fx.home_dir, &fx.repo_id).unwrap();
        fs::remove_file(&trust_root_file).unwrap();
        assert_eq!(
            verifier.load_effective_policy().unwrap_err().code(),
            Some(ApprovalErrorCode::ApprovalTrustRootMissing)
        );
    }
}
