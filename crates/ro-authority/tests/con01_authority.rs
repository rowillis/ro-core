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
    read_consumed_nonces,
};
use ro_authority::tty::{
    parse_confirmation_response, ConinConfirmationReader, ConinConsoleBackend,
    NonInteractiveReader,
};
use ro_authority::verifier::{ApprovalRequest, ApprovalSubmission, AuthorityVerifier};
use ro_store::store::RoStore;
use suite_contracts::approval::{
    ApprovalErrorCode, ApprovalProof, ApprovalProofKind, AuthorityPolicy, SoDMode,
    SuiteSessionClaims,
};
use suite_contracts::CONTRACT_SCHEMA_VERSION;
use tempfile::TempDir;

struct TestClock {
    now: u64,
}

impl TestClock {
    fn new(now: u64) -> Self {
        Self { now }
    }
}

impl Clock for TestClock {
    fn now_unix_secs(&self) -> u64 {
        self.now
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
