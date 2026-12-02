//! `CON-01` AuthorityVerifier enforcing `Solo` and `Regulated` approval rules, nonce replay rejection, and `ApprovalReceipt` persistence.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use ro_store::atomic::{append_jsonl_event, atomic_write_json, sha256_hex};
use ro_store::lock::DEFAULT_LOCK_TIMEOUT;
use ro_store::store::RoStore;
use suite_contracts::approval::{
    ApprovalProof, ApprovalProofKind, ApprovalReceipt, AuthorityPolicy, PersonSignedToken,
    SoDMode, SuiteSessionToken,
};
use suite_contracts::CONTRACT_SCHEMA_VERSION;

use crate::clock::Clock;
use crate::digest::{compute_action_digest, host_trust_root_path, validate_repo_id};
use crate::error::AuthorityError;
use crate::keystore::{generate_nonce, is_valid_nonce, verify_ed25519_hex};
use crate::trust_root::{
    approval_nonces_path, approval_receipts_path, authority_history_path,
    authority_policy_mirror_path, canonical_policy_digest, read_approval_receipts,
    read_authority_history, read_consumed_nonces, read_host_trust_root, verify_policy_signature,
    write_host_trust_root, AuthorityHistoryEntry, AuthorityHistoryEvent, ConsumedNonceRecord,
};
use crate::tty::{InteractiveConfirmationReader, NonInteractiveReader, TtyPromptRequest};

/// Request metadata for a human-gated action requiring `CON-01` confirmation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalRequest {
    pub actor: String,
    pub actor_role: Option<String>,
    pub required_approver_role: Option<String>,
    pub action_digest: String,
    pub summary: String,
}

/// Out-of-band proof submission for `verify_and_record`.
#[derive(Debug, Clone)]
pub enum ApprovalSubmission {
    /// Cryptographic proof (`PersonSigned` or `SuiteSession`). Passing `TtyInteractiveAck` directly is refused.
    Proof(ApprovalProof),
    /// Request live interactive TTY confirmation (`Solo` mode only).
    InteractiveTty { approver_id: String },
}

struct VerifiedApproval {
    approver_id: String,
    role: String,
    proof_kind: ApprovalProofKind,
    issued_at: u64,
    expires_at: u64,
    nonce: String,
}

/// `CON-01` authority verifier bound to a repository `.ro/` store and out-of-repo host trust root.
pub struct AuthorityVerifier<'a> {
    store: &'a RoStore,
    repo_id: String,
    trust_root_path: PathBuf,
    clock: &'a dyn Clock,
}

impl<'a> AuthorityVerifier<'a> {
    pub fn new(
        store: &'a RoStore,
        repo_id: impl Into<String>,
        trust_root_path: impl Into<PathBuf>,
        clock: &'a dyn Clock,
    ) -> Result<Self, AuthorityError> {
        let repo_id = repo_id.into();
        validate_repo_id(&repo_id)?;
        Ok(Self {
            store,
            repo_id,
            trust_root_path: trust_root_path.into(),
            clock,
        })
    }

    pub fn from_home_dir(
        store: &'a RoStore,
        repo_id: impl Into<String>,
        home_dir: &Path,
        clock: &'a dyn Clock,
    ) -> Result<Self, AuthorityError> {
        let repo_id = repo_id.into();
        let trust_root_path = host_trust_root_path(home_dir, &repo_id)?;
        Self::new(store, repo_id, trust_root_path, clock)
    }

    pub fn trust_root_path(&self) -> &Path {
        &self.trust_root_path
    }

    pub fn repo_id(&self) -> &str {
        &self.repo_id
    }

    /// Computes the canonical `action_digest` for a policy change (used to sign `Regulated` policy updates/downgrades).
    pub fn policy_change_action_digest(new_policy: &AuthorityPolicy) -> Result<String, AuthorityError> {
        let payload = new_policy
            .canonical_signing_payload()
            .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
        Ok(compute_action_digest(
            "authority.policy_update",
            &new_policy.repo_id,
            &payload,
        ))
    }

    /// Initializes an unsigned `Solo` baseline in `.ro/authority-history.jsonl` if history is empty.
    pub fn init_solo_baseline(&self) -> Result<(), AuthorityError> {
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let history = read_authority_history(self.store.ro_dir())?;
        if !history.is_empty() {
            return Ok(());
        }
        let now = self.clock.now_unix_secs();
        let entry = AuthorityHistoryEntry {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            entry_id: format!("AUTH-HIST-{}", &sha256_hex(format!("{}:solo:{now}", self.repo_id).as_bytes())[..16]),
            repo_id: self.repo_id.clone(),
            event: AuthorityHistoryEvent::SoloBaselineInitialized,
            sod_mode: SoDMode::Solo,
            policy_digest: String::new(),
            recorded_at: now,
            receipt_id: None,
            signature_hex: None,
            policy_snapshot: None,
            authorization_proof: None,
        };
        append_jsonl_event(&authority_history_path(self.store.ro_dir()), &entry)?;
        Ok(())
    }

    /// Enables `Regulated` mode from initial/`Solo` state by writing the host trust root,
    /// optional signed in-repo mirror, and signed `RegulatedEnabled` history entry.
    pub fn enable_regulated(
        &self,
        policy: &AuthorityPolicy,
        write_in_repo_mirror: bool,
    ) -> Result<(), AuthorityError> {
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        if policy.repo_id != self.repo_id {
            return Err(AuthorityError::token_invalid(format!(
                "policy repo_id {:?} does not match verifier repo_id {:?}",
                policy.repo_id, self.repo_id
            )));
        }
        if policy.sod_mode != SoDMode::Regulated {
            return Err(AuthorityError::token_invalid(
                "enable_regulated requires SoDMode::Regulated",
            ));
        }
        policy
            .validate()
            .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
        verify_policy_signature(policy, policy)?;

        let history = read_authority_history(self.store.ro_dir())?;
        let receipts = read_approval_receipts(self.store.ro_dir())?;
        if is_regulated_lock_active(&history, &receipts, &self.repo_id) {
            return Err(AuthorityError::out_of_band_required(
                "repository is already in Regulated mode; use update_policy with a valid Regulated CON-01 proof",
            ));
        }

        if let Some(existing_host_policy) = read_host_trust_root(&self.trust_root_path)? {
            if existing_host_policy.repo_id != self.repo_id {
                return Err(AuthorityError::token_invalid(format!(
                    "existing host trust root repo_id {:?} does not match verifier repo_id {:?}",
                    existing_host_policy.repo_id, self.repo_id
                )));
            }
            if existing_host_policy.sod_mode == SoDMode::Regulated {
                return Err(AuthorityError::out_of_band_required(
                    "host trust root is already in Regulated mode; use update_policy with a valid Regulated CON-01 proof",
                ));
            }
        }

        write_host_trust_root(&self.trust_root_path, policy)?;
        let mirror_path = authority_policy_mirror_path(self.store.ro_dir());
        if write_in_repo_mirror {
            atomic_write_json(&mirror_path, policy)?;
        } else if mirror_path.exists() {
            fs::remove_file(&mirror_path)?;
        }

        let now = self.clock.now_unix_secs();
        let policy_digest = canonical_policy_digest(policy)?;
        let entry = AuthorityHistoryEntry {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            entry_id: format!(
                "AUTH-HIST-{}",
                &sha256_hex(format!("{}:regulated:{policy_digest}:{now}", self.repo_id).as_bytes())[..16]
            ),
            repo_id: self.repo_id.clone(),
            event: AuthorityHistoryEvent::RegulatedEnabled,
            sod_mode: SoDMode::Regulated,
            policy_digest,
            recorded_at: now,
            receipt_id: None,
            signature_hex: Some(policy.policy_signature_hex.clone()),
            policy_snapshot: Some(policy.clone()),
            authorization_proof: None,
        };
        append_jsonl_event(&authority_history_path(self.store.ro_dir()), &entry)?;
        Ok(())
    }

    /// Updates an existing `AuthorityPolicy` (including any downgrade from `Regulated` to `Solo`
    /// or public-key/role change). When currently in `Regulated` mode, requires a valid existing
    /// `Regulated` `CON-01` cryptographic proof bound to `policy_change_action_digest(new_policy)`.
    pub fn update_policy(
        &self,
        new_policy: &AuthorityPolicy,
        actor: &str,
        actor_role: Option<&str>,
        required_approver_role: Option<&str>,
        proof: Option<ApprovalProof>,
        write_in_repo_mirror: bool,
    ) -> Result<Option<ApprovalReceipt>, AuthorityError> {
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        if new_policy.repo_id != self.repo_id {
            return Err(AuthorityError::token_invalid(format!(
                "policy repo_id {:?} does not match verifier repo_id {:?}",
                new_policy.repo_id, self.repo_id
            )));
        }
        new_policy
            .validate()
            .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;

        let current_policy = self.load_effective_policy_locked()?;
        let action_digest = Self::policy_change_action_digest(new_policy)?;

        let (pending_approval, recorded_proof) = if current_policy.sod_mode == SoDMode::Regulated {
            let provided_proof = proof.ok_or_else(|| {
                AuthorityError::out_of_band_required(
                    "modifying trusted keys or downgrading from Regulated mode requires a valid Regulated CON-01 proof",
                )
            })?;
            let req = ApprovalRequest {
                actor: actor.to_string(),
                actor_role: actor_role.map(ToString::to_string),
                required_approver_role: required_approver_role.map(ToString::to_string),
                action_digest,
                summary: format!(
                    "Update authority policy for {} (mode={})",
                    self.repo_id, new_policy.sod_mode
                ),
            };
            let verified = self.verify_submission_against_policy(
                &current_policy,
                &req,
                ApprovalSubmission::Proof(provided_proof.clone()),
                &NonInteractiveReader,
            )?;
            (Some((req, verified)), Some(provided_proof))
        } else {
            (None, None)
        };

        // Always validate the new policy's self-signature before any mutation so subsequent
        // `load_effective_policy_locked()` checks cannot be bricked by key rotation or mirrors.
        if write_in_repo_mirror || new_policy.sod_mode == SoDMode::Regulated {
            verify_policy_signature(new_policy, new_policy)?;
        }

        // Write host trust root BEFORE mutating `.ro/` nonces, receipts, mirror, or history so a
        // host trust-root write failure leaves canonical `.ro/` state untouched.
        write_host_trust_root(&self.trust_root_path, new_policy)?;

        let mirror_path = authority_policy_mirror_path(self.store.ro_dir());
        if write_in_repo_mirror {
            atomic_write_json(&mirror_path, new_policy)?;
        } else if mirror_path.exists() {
            fs::remove_file(&mirror_path)?;
        }

        let receipt = match pending_approval {
            Some((req, verified)) => {
                Some(self.persist_verified_approval(&current_policy, &req, verified)?)
            }
            None => None,
        };

        let event = match (current_policy.sod_mode, new_policy.sod_mode) {
            (SoDMode::Regulated, SoDMode::Solo) => AuthorityHistoryEvent::DowngradedToSolo,
            (SoDMode::Solo, SoDMode::Regulated) => AuthorityHistoryEvent::RegulatedEnabled,
            _ => AuthorityHistoryEvent::PolicyUpdated,
        };
        let now = self.clock.now_unix_secs();
        let policy_digest = canonical_policy_digest(new_policy)?;
        let entry = AuthorityHistoryEntry {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            entry_id: format!(
                "AUTH-HIST-{}",
                &sha256_hex(format!("{}:{policy_digest}:{now}", self.repo_id).as_bytes())[..16]
            ),
            repo_id: self.repo_id.clone(),
            event,
            sod_mode: new_policy.sod_mode,
            policy_digest,
            recorded_at: now,
            receipt_id: receipt.as_ref().map(|r| r.receipt_id.clone()),
            signature_hex: if new_policy.policy_signature_hex.is_empty() {
                None
            } else {
                Some(new_policy.policy_signature_hex.clone())
            },
            policy_snapshot: Some(new_policy.clone()),
            authorization_proof: recorded_proof,
        };
        append_jsonl_event(&authority_history_path(self.store.ro_dir()), &entry)?;
        Ok(receipt)
    }

    /// Loads and verifies the effective `AuthorityPolicy` against `.ro/authority-history.jsonl`,
    /// the host trust root, and any `.ro/authority-policy.json` mirror.
    pub fn load_effective_policy(&self) -> Result<AuthorityPolicy, AuthorityError> {
        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        self.load_effective_policy_locked()
    }

    /// Verifies an approval submission against the effective authority policy, enforces replay
    /// protection and SoD, and atomically records the consumed nonce and immutable
    /// `ApprovalReceipt` in `.ro/`. On any refusal, leaves canonical `.ro/` state untouched.
    pub fn verify_and_record(
        &self,
        request: &ApprovalRequest,
        submission: ApprovalSubmission,
        tty_reader: &dyn InteractiveConfirmationReader,
    ) -> Result<ApprovalReceipt, AuthorityError> {
        if request.actor.trim().is_empty() || request.action_digest.trim().is_empty() {
            return Err(AuthorityError::token_invalid(
                "approval request actor and action_digest must be non-empty",
            ));
        }
        // Perform blocking TTY confirmation outside `.store.lock` so slow or concurrent terminal
        // prompts do not starve unrelated `.ro/` mutations, then reload policy under the lock.
        let tty_ack = match submission {
            ApprovalSubmission::InteractiveTty { approver_id } => {
                let initial_policy = {
                    let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
                    self.load_effective_policy_locked()?
                };
                if initial_policy.sod_mode == SoDMode::Regulated {
                    return Err(AuthorityError::out_of_band_required(
                        "Regulated mode strictly rejects TTY-only confirmations; provide a PersonSignedToken or SuiteSessionToken",
                    ));
                }
                if approver_id.trim().is_empty() {
                    return Err(AuthorityError::token_invalid(
                        "interactive approver_id must be non-empty",
                    ));
                }
                let tty_req = TtyPromptRequest {
                    approver_id: &approver_id,
                    action_digest: &request.action_digest,
                    summary: &request.summary,
                };
                let ack = tty_reader.confirm(&tty_req, self.clock.now_unix_secs())?;
                Some(ack)
            }
            other => {
                let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
                let policy = self.load_effective_policy_locked()?;
                let verified =
                    self.verify_submission_against_policy(&policy, request, other, tty_reader)?;
                return self.persist_verified_approval(&policy, request, verified);
            }
        };

        let _guard = self.store.lock_exclusive(DEFAULT_LOCK_TIMEOUT)?;
        let policy = self.load_effective_policy_locked()?;
        if policy.sod_mode == SoDMode::Regulated {
            return Err(AuthorityError::out_of_band_required(
                "Regulated mode strictly rejects TTY-only confirmations; provide a PersonSignedToken or SuiteSessionToken",
            ));
        }
        validate_approval_request_trim(request)?;
        let verified = match tty_ack {
            Some(ApprovalProof::TtyInteractiveAck { approver_id, ack_at }) => VerifiedApproval {
                approver_id,
                role: "solo_operator".to_string(),
                proof_kind: ApprovalProofKind::TtyInteractiveAck,
                issued_at: ack_at,
                expires_at: ack_at,
                nonce: generate_nonce(),
            },
            _ => {
                return Err(AuthorityError::out_of_band_required(
                    "interactive confirmation reader returned non-TTY proof",
                ));
            }
        };
        self.persist_verified_approval(&policy, request, verified)
    }

    fn load_effective_policy_locked(&self) -> Result<AuthorityPolicy, AuthorityError> {
        let history = read_authority_history(self.store.ro_dir())?;
        let receipts = read_approval_receipts(self.store.ro_dir())?;
        let regulated_locked = is_regulated_lock_active(&history, &receipts, &self.repo_id);
        let host_policy = read_host_trust_root(&self.trust_root_path)?;

        let effective = match host_policy {
            Some(policy) => {
                if policy.repo_id != self.repo_id {
                    return Err(AuthorityError::token_invalid(format!(
                        "host trust root repo_id {:?} does not match {:?}",
                        policy.repo_id, self.repo_id
                    )));
                }
                if regulated_locked && policy.sod_mode != SoDMode::Regulated {
                    return Err(AuthorityError::token_invalid(
                        "host trust root downgraded to Solo without an authorized Regulated downgrade in .ro/authority-history.jsonl",
                    ));
                }
                if policy.sod_mode == SoDMode::Regulated {
                    verify_policy_signature(&policy, &policy)?;
                }
                policy
            }
            None => {
                if regulated_locked {
                    return Err(AuthorityError::trust_root_missing(format!(
                        "Regulated mode is recorded in .ro/authority-history.jsonl, but host trust root {} is missing",
                        self.trust_root_path.display()
                    )));
                }
                AuthorityPolicy {
                    schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
                    repo_id: self.repo_id.clone(),
                    sod_mode: SoDMode::Solo,
                    trusted_approver_keys: BTreeMap::new(),
                    trusted_suite_issuer_keys: BTreeMap::new(),
                    four_eyes_roles: BTreeMap::new(),
                    policy_signature_hex: String::new(),
                }
            }
        };

        // If an optional in-repo mirror `.ro/authority-policy.json` exists, it must match the host trust root
        // and carry a valid signature verifiable against the host trust root.
        let mirror_path = authority_policy_mirror_path(self.store.ro_dir());
        if mirror_path.exists() {
            let bytes = fs::read(&mirror_path)?;
            let mirror: AuthorityPolicy = serde_json::from_slice(&bytes).map_err(|err| {
                AuthorityError::token_invalid(format!(
                    "in-repo authority-policy.json mirror is malformed: {err}"
                ))
            })?;
            mirror
                .validate()
                .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
            let host_payload = effective
                .canonical_signing_payload()
                .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
            let mirror_payload = mirror
                .canonical_signing_payload()
                .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
            if host_payload != mirror_payload {
                return Err(AuthorityError::token_invalid(
                    "in-repo .ro/authority-policy.json mirror does not match host trust root",
                ));
            }
            verify_policy_signature(&mirror, &effective)?;
        }

        Ok(effective)
    }

    fn verify_submission_against_policy(
        &self,
        policy: &AuthorityPolicy,
        request: &ApprovalRequest,
        submission: ApprovalSubmission,
        tty_reader: &dyn InteractiveConfirmationReader,
    ) -> Result<VerifiedApproval, AuthorityError> {
        if request.actor.trim().is_empty() || request.action_digest.trim().is_empty() {
            return Err(AuthorityError::token_invalid(
                "approval request actor and action_digest must be non-empty",
            ));
        }

        let now = self.clock.now_unix_secs();

        let verified = match submission {
            ApprovalSubmission::InteractiveTty { approver_id } => {
                if policy.sod_mode == SoDMode::Regulated {
                    return Err(AuthorityError::out_of_band_required(
                        "Regulated mode strictly rejects TTY-only confirmations; provide a PersonSignedToken or SuiteSessionToken",
                    ));
                }
                if approver_id.trim().is_empty() {
                    return Err(AuthorityError::token_invalid(
                        "interactive approver_id must be non-empty",
                    ));
                }
                let tty_req = TtyPromptRequest {
                    approver_id: &approver_id,
                    action_digest: &request.action_digest,
                    summary: &request.summary,
                };
                match tty_reader.confirm(&tty_req, now)? {
                    ApprovalProof::TtyInteractiveAck { approver_id, ack_at } => VerifiedApproval {
                        approver_id,
                        role: "solo_operator".to_string(),
                        proof_kind: ApprovalProofKind::TtyInteractiveAck,
                        issued_at: ack_at,
                        expires_at: ack_at,
                        nonce: generate_nonce(),
                    },
                    _ => {
                        return Err(AuthorityError::out_of_band_required(
                            "interactive confirmation reader returned non-TTY proof",
                        ));
                    }
                }
            }
            ApprovalSubmission::Proof(ApprovalProof::TtyInteractiveAck { .. }) => {
                return Err(AuthorityError::out_of_band_required(
                    "direct TtyInteractiveAck proofs are rejected; interactive confirmations must come from a live TTY reader in Solo mode",
                ));
            }
            ApprovalSubmission::Proof(ApprovalProof::PersonSigned(token)) => {
                self.verify_person_signed_token(policy, request, &token, now)?
            }
            ApprovalSubmission::Proof(ApprovalProof::SuiteSession(token)) => {
                self.verify_suite_session_token(policy, request, &token, now)?
            }
        };

        // Enforce Regulated SoD rules (`approved_by != actor` and Four-Eyes role/persona separation)
        if policy.sod_mode == SoDMode::Regulated {
            let actor_trimmed = request.actor.trim();
            let approver_trimmed = verified.approver_id.trim();
            let approver_role_trimmed = verified.role.trim();
            if approver_trimmed == actor_trimmed {
                return Err(AuthorityError::self_forbidden(format!(
                    "Regulated mode forbids self-approval by {actor_trimmed:?}"
                )));
            }
            enforce_four_eyes_sod(
                policy,
                request,
                actor_trimmed,
                approver_trimmed,
                approver_role_trimmed,
            )?;
        }

        if request.actor != request.actor.trim() {
            return Err(AuthorityError::token_invalid(
                "approval request actor must not contain leading or trailing whitespace",
            ));
        }
        if request.action_digest != request.action_digest.trim() {
            return Err(AuthorityError::token_invalid(
                "approval request action_digest must not contain leading or trailing whitespace",
            ));
        }

        Ok(verified)
    }

    fn verify_person_signed_token(
        &self,
        policy: &AuthorityPolicy,
        request: &ApprovalRequest,
        token: &PersonSignedToken,
        now: u64,
    ) -> Result<VerifiedApproval, AuthorityError> {
        token
            .validate()
            .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;

        if token.action_digest != request.action_digest {
            return Err(AuthorityError::token_invalid(
                "PersonSignedToken action_digest does not match requested action_digest",
            ));
        }
        if !is_valid_nonce(&token.nonce) {
            return Err(AuthorityError::token_invalid(
                "PersonSignedToken nonce must be >=128-bit hex or UUID v4",
            ));
        }

        let trusted_pk = policy
            .trusted_approver_keys
            .get(&token.approver_id)
            .ok_or_else(|| {
                AuthorityError::token_invalid(format!(
                    "approver {:?} is not enrolled in trusted_approver_keys",
                    token.approver_id
                ))
            })?;
        if !trusted_pk.eq_ignore_ascii_case(&token.public_key_hex) {
            return Err(AuthorityError::token_invalid(format!(
                "public_key_hex for approver {:?} does not match host trust root",
                token.approver_id
            )));
        }

        let payload = token
            .canonical_signing_payload()
            .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
        verify_ed25519_hex(trusted_pk, &payload, &token.signature_hex)?;

        if now > token.expires_at {
            return Err(AuthorityError::token_expired(format!(
                "PersonSignedToken expired at {} (now={now})",
                token.expires_at
            )));
        }

        self.check_nonce_unused(&token.nonce)?;

        Ok(VerifiedApproval {
            approver_id: token.approver_id.clone(),
            role: token.role.clone(),
            proof_kind: ApprovalProofKind::PersonSignedToken,
            issued_at: token.issued_at,
            expires_at: token.expires_at,
            nonce: token.nonce.clone(),
        })
    }

    fn verify_suite_session_token(
        &self,
        policy: &AuthorityPolicy,
        request: &ApprovalRequest,
        token: &SuiteSessionToken,
        now: u64,
    ) -> Result<VerifiedApproval, AuthorityError> {
        token
            .validate()
            .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;

        let claims = &token.claims;
        if claims.action_digest != request.action_digest {
            return Err(AuthorityError::token_invalid(
                "SuiteSessionToken action_digest does not match requested action_digest",
            ));
        }
        if !is_valid_nonce(&claims.nonce) {
            return Err(AuthorityError::token_invalid(
                "SuiteSessionToken nonce must be >=128-bit hex or UUID v4",
            ));
        }

        let issuer_pk = policy
            .trusted_suite_issuer_keys
            .get(&claims.issuer_id)
            .ok_or_else(|| {
                AuthorityError::token_invalid(format!(
                    "issuer {:?} is not enrolled in trusted_suite_issuer_keys",
                    claims.issuer_id
                ))
            })?;

        let payload = claims
            .canonical_signing_payload()
            .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
        verify_ed25519_hex(issuer_pk, &payload, &token.signature_hex)?;

        if now > claims.expires_at {
            return Err(AuthorityError::token_expired(format!(
                "SuiteSessionToken expired at {} (now={now})",
                claims.expires_at
            )));
        }

        self.check_nonce_unused(&claims.nonce)?;

        Ok(VerifiedApproval {
            approver_id: claims.approver_id.clone(),
            role: claims.role.clone(),
            proof_kind: ApprovalProofKind::SuiteSessionToken,
            issued_at: claims.issued_at,
            expires_at: claims.expires_at,
            nonce: claims.nonce.clone(),
        })
    }

    fn check_nonce_unused(&self, nonce: &str) -> Result<(), AuthorityError> {
        let consumed = read_consumed_nonces(self.store.ro_dir())?;
        if consumed.iter().any(|rec| rec.nonce == nonce) {
            return Err(AuthorityError::token_replayed(format!(
                "approval token nonce {nonce:?} has already been consumed"
            )));
        }
        Ok(())
    }

    fn persist_verified_approval(
        &self,
        policy: &AuthorityPolicy,
        request: &ApprovalRequest,
        verified: VerifiedApproval,
    ) -> Result<ApprovalReceipt, AuthorityError> {
        let now = self.clock.now_unix_secs();
        let receipt_id = format!(
            "RCPT-{}",
            &sha256_hex(
                format!(
                    "{}:{}:{}:{}:{now}",
                    self.repo_id, request.action_digest, verified.approver_id, verified.nonce
                )
                .as_bytes()
            )[..16]
        );

        let receipt = ApprovalReceipt {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            receipt_id,
            actor: request.actor.clone(),
            approver_id: verified.approver_id.clone(),
            role: verified.role,
            proof_kind: verified.proof_kind,
            action_digest: request.action_digest.clone(),
            issued_at: verified.issued_at,
            expires_at: verified.expires_at,
            verified_at: now,
            sod_mode: policy.sod_mode,
            nonce: verified.nonce.clone(),
        };
        receipt
            .validate()
            .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;

        let nonce_record = ConsumedNonceRecord {
            schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
            approver_id: verified.approver_id,
            nonce: verified.nonce,
            action_digest: request.action_digest.clone(),
            expires_at: verified.expires_at,
            consumed_at: now,
        };

        append_jsonl_event(&approval_nonces_path(self.store.ro_dir()), &nonce_record)?;
        append_jsonl_event(&approval_receipts_path(self.store.ro_dir()), &receipt)?;
        Ok(receipt)
    }
}

fn validate_approval_request_trim(request: &ApprovalRequest) -> Result<(), AuthorityError> {
    if request.actor != request.actor.trim() {
        return Err(AuthorityError::token_invalid(
            "approval request actor must not contain leading or trailing whitespace",
        ));
    }
    if request.action_digest != request.action_digest.trim() {
        return Err(AuthorityError::token_invalid(
            "approval request action_digest must not contain leading or trailing whitespace",
        ));
    }
    Ok(())
}

fn validated_regulated_snapshot<'a>(
    entry: &'a AuthorityHistoryEntry,
    repo_id: &str,
) -> Option<&'a AuthorityPolicy> {
    if entry.schema_version != CONTRACT_SCHEMA_VERSION
        || entry.repo_id != repo_id
        || entry.sod_mode != SoDMode::Regulated
    {
        return None;
    }
    let snap = entry.policy_snapshot.as_ref()?;
    if snap.repo_id != repo_id || snap.sod_mode != SoDMode::Regulated {
        return None;
    }
    snap.validate().ok()?;
    if canonical_policy_digest(snap).ok().as_deref() != Some(entry.policy_digest.as_str()) {
        return None;
    }
    verify_policy_signature(snap, snap).ok()?;
    Some(snap)
}

#[derive(Default)]
struct HistoryReplayState {
    last_recorded_at: Option<u64>,
    used_nonces: HashSet<String>,
    used_receipt_ids: HashSet<String>,
}

struct VerifiedHistoryTransition {
    nonce: String,
    receipt_id: String,
}

fn verify_history_transition_proof(
    prev_policy: Option<&AuthorityPolicy>,
    entry: &AuthorityHistoryEntry,
    receipts: &[ApprovalReceipt],
    repo_id: &str,
    expected_target_mode: SoDMode,
    replay_state: &HistoryReplayState,
) -> Option<VerifiedHistoryTransition> {
    let prev = prev_policy?;
    if let Some(min_ts) = replay_state.last_recorded_at {
        if entry.recorded_at < min_ts {
            return None;
        }
    }
    if entry.schema_version != CONTRACT_SCHEMA_VERSION
        || entry.repo_id != repo_id
        || entry.sod_mode != expected_target_mode
    {
        return None;
    }
    let new_policy = entry.policy_snapshot.as_ref()?;
    if new_policy.repo_id != repo_id
        || new_policy.sod_mode != expected_target_mode
        || new_policy.validate().is_err()
    {
        return None;
    }
    if canonical_policy_digest(new_policy).ok().as_deref() != Some(entry.policy_digest.as_str()) {
        return None;
    }
    if expected_target_mode == SoDMode::Regulated
        && verify_policy_signature(new_policy, new_policy).is_err()
    {
        return None;
    }
    let expected_digest = AuthorityVerifier::policy_change_action_digest(new_policy).ok()?;
    let proof = entry.authorization_proof.as_ref()?;

    let (proof_kind, approver_id, role, nonce, issued_at, expires_at) = match proof {
        ApprovalProof::PersonSigned(token) => {
            if token.validate().is_err()
                || token.action_digest != expected_digest
                || !is_valid_nonce(&token.nonce)
                || entry.recorded_at > token.expires_at
            {
                return None;
            }
            let trusted_pk = prev.trusted_approver_keys.get(&token.approver_id)?;
            if !trusted_pk.eq_ignore_ascii_case(&token.public_key_hex) {
                return None;
            }
            let payload = token.canonical_signing_payload().ok()?;
            if verify_ed25519_hex(trusted_pk, &payload, &token.signature_hex).is_err() {
                return None;
            }
            (
                ApprovalProofKind::PersonSignedToken,
                token.approver_id.as_str(),
                token.role.as_str(),
                token.nonce.as_str(),
                token.issued_at,
                token.expires_at,
            )
        }
        ApprovalProof::SuiteSession(token) => {
            let claims = &token.claims;
            if token.validate().is_err()
                || claims.action_digest != expected_digest
                || !is_valid_nonce(&claims.nonce)
                || entry.recorded_at > claims.expires_at
            {
                return None;
            }
            let issuer_pk = prev.trusted_suite_issuer_keys.get(&claims.issuer_id)?;
            let payload = claims.canonical_signing_payload().ok()?;
            if verify_ed25519_hex(issuer_pk, &payload, &token.signature_hex).is_err() {
                return None;
            }
            (
                ApprovalProofKind::SuiteSessionToken,
                claims.approver_id.as_str(),
                claims.role.as_str(),
                claims.nonce.as_str(),
                claims.issued_at,
                claims.expires_at,
            )
        }
        ApprovalProof::TtyInteractiveAck { .. } => return None,
    };

    if replay_state.used_nonces.contains(nonce) {
        return None;
    }

    let rid = entry
        .receipt_id
        .as_deref()
        .filter(|rid| !rid.trim().is_empty())?;
    if replay_state.used_receipt_ids.contains(rid) {
        return None;
    }

    let receipt_ok = receipts.iter().any(|r| {
        if r.validate().is_err()
            || r.schema_version != CONTRACT_SCHEMA_VERSION
            || r.receipt_id != rid
            || r.sod_mode != SoDMode::Regulated
            || r.proof_kind != proof_kind
            || r.action_digest != expected_digest
            || r.approver_id != approver_id
            || r.role != role
            || r.nonce != nonce
            || r.issued_at != issued_at
            || r.expires_at != expires_at
            || r.verified_at > expires_at
            || r.actor != r.actor.trim()
            || r.actor.is_empty()
            || r.approver_id.trim() == r.actor.trim()
        {
            return false;
        }
        let sod_req = ApprovalRequest {
            actor: r.actor.clone(),
            actor_role: None,
            required_approver_role: None,
            action_digest: expected_digest.clone(),
            summary: String::new(),
        };
        enforce_four_eyes_sod(
            prev,
            &sod_req,
            r.actor.trim(),
            r.approver_id.trim(),
            r.role.trim(),
        )
        .is_ok()
    });

    if receipt_ok {
        Some(VerifiedHistoryTransition {
            nonce: nonce.to_string(),
            receipt_id: rid.to_string(),
        })
    } else {
        None
    }
}

fn is_regulated_lock_active(
    history: &[AuthorityHistoryEntry],
    receipts: &[ApprovalReceipt],
    repo_id: &str,
) -> bool {
    let mut regulated = false;
    let mut active_regulated_policy: Option<&AuthorityPolicy> = None;
    let mut replay_state = HistoryReplayState::default();

    for entry in history {
        match entry.event {
            AuthorityHistoryEvent::RegulatedEnabled => {
                if !regulated {
                    regulated = true;
                    active_regulated_policy = validated_regulated_snapshot(entry, repo_id);
                    replay_state.last_recorded_at = Some(
                        replay_state
                            .last_recorded_at
                            .map_or(entry.recorded_at, |prev| prev.max(entry.recorded_at)),
                    );
                }
            }
            AuthorityHistoryEvent::DowngradedToSolo => {
                if regulated {
                    if let Some(transition) = verify_history_transition_proof(
                        active_regulated_policy,
                        entry,
                        receipts,
                        repo_id,
                        SoDMode::Solo,
                        &replay_state,
                    ) {
                        replay_state.used_nonces.insert(transition.nonce);
                        replay_state.used_receipt_ids.insert(transition.receipt_id);
                        replay_state.last_recorded_at = Some(entry.recorded_at);
                        regulated = false;
                        active_regulated_policy = None;
                    }
                }
            }
            AuthorityHistoryEvent::PolicyUpdated => {
                if entry.sod_mode == SoDMode::Regulated {
                    if !regulated {
                        regulated = true;
                        active_regulated_policy = validated_regulated_snapshot(entry, repo_id);
                        replay_state.last_recorded_at = Some(
                            replay_state
                                .last_recorded_at
                                .map_or(entry.recorded_at, |prev| prev.max(entry.recorded_at)),
                        );
                    } else if let Some(transition) = verify_history_transition_proof(
                        active_regulated_policy,
                        entry,
                        receipts,
                        repo_id,
                        SoDMode::Regulated,
                        &replay_state,
                    ) {
                        replay_state.used_nonces.insert(transition.nonce);
                        replay_state.used_receipt_ids.insert(transition.receipt_id);
                        replay_state.last_recorded_at = Some(entry.recorded_at);
                        active_regulated_policy = entry.policy_snapshot.as_ref();
                    }
                }
            }
            AuthorityHistoryEvent::SoloBaselineInitialized => {}
        }
    }
    regulated
}

fn enforce_four_eyes_sod(
    policy: &AuthorityPolicy,
    request: &ApprovalRequest,
    actor_id: &str,
    approver_id: &str,
    approver_role: &str,
) -> Result<(), AuthorityError> {
    if !policy.four_eyes_roles.is_empty() {
        let bound_role = policy.four_eyes_roles.get(approver_id).ok_or_else(|| {
            AuthorityError::sod_four_eyes_violation(format!(
                "Four-Eyes SoD violation: approver {approver_id:?} is not bound in policy four_eyes_roles"
            ))
        })?;
        if bound_role != approver_role {
            return Err(AuthorityError::sod_four_eyes_violation(format!(
                "approver {approver_id:?} presented role {approver_role:?}, expected bound role {bound_role:?}"
            )));
        }
    }
    if let Some(actor_role) = request.actor_role.as_deref().map(str::trim) {
        if actor_role == approver_role {
            return Err(AuthorityError::sod_four_eyes_violation(format!(
                "Four-Eyes SoD violation: approver role {approver_role:?} matches actor role {actor_role:?}"
            )));
        }
    }
    if let Some(policy_actor_role) = policy.four_eyes_roles.get(actor_id) {
        if policy_actor_role == approver_role {
            return Err(AuthorityError::sod_four_eyes_violation(format!(
                "Four-Eyes SoD violation: approver role {approver_role:?} matches actor {actor_id:?}'s policy role {policy_actor_role:?}"
            )));
        }
    }
    if let Some(required_role) = request.required_approver_role.as_deref().map(str::trim) {
        if required_role != approver_role {
            return Err(AuthorityError::sod_four_eyes_violation(format!(
                "Four-Eyes SoD violation: approver role {approver_role:?} does not satisfy required role {required_role:?}"
            )));
        }
    }
    Ok(())
}
