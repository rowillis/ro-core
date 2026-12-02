//! Ed25519 `KeyStore` trait, passphrase-encrypted local keyfile store, OS keychain hook, and token sign/verify helpers.

use std::fs;
use std::path::{Path, PathBuf};

use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use rand::rngs::OsRng;
use rand::RngCore;
use ro_store::atomic::{atomic_write_json, read_json};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use suite_contracts::approval::{
    AuthorityPolicy, PersonSignedToken, SuiteSessionClaims, SuiteSessionToken,
};
use suite_contracts::CONTRACT_SCHEMA_VERSION;

use crate::error::AuthorityError;

const KEYFILE_SCHEMA_VERSION: &str = "1.0";
const KDF_ROUNDS: u32 = 10_000;

/// Abstract signing backend for Ed25519 approver and issuer keys.
pub trait KeyStore: Send + Sync {
    fn generate_key(&self, key_id: &str) -> Result<String, AuthorityError>;
    fn public_key_hex(&self, key_id: &str) -> Result<String, AuthorityError>;
    fn sign(&self, key_id: &str, payload: &[u8]) -> Result<String, AuthorityError>;
    fn has_key(&self, key_id: &str) -> bool;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct EncryptedKeyFile {
    schema_version: String,
    key_id: String,
    public_key_hex: String,
    kdf_rounds: u32,
    salt_hex: String,
    iv_hex: String,
    ciphertext_hex: String,
    mac_hex: String,
}

fn validate_key_id(key_id: &str) -> Result<(), AuthorityError> {
    if key_id.is_empty()
        || key_id.trim() != key_id
        || key_id == "."
        || key_id == ".."
        || key_id.contains('/')
        || key_id.contains('\\')
        || key_id.contains("..")
        || key_id.contains('\0')
        || !key_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(AuthorityError::KeyStore {
            detail: format!("invalid key_id: {key_id:?}"),
        });
    }
    Ok(())
}

fn derive_enc_and_mac_keys(passphrase: &str, salt: &[u8], rounds: u32) -> ([u8; 32], [u8; 32]) {
    let mut state = {
        let mut h = Sha256::new();
        h.update(b"ro-authority-kdf-v1");
        h.update(salt);
        h.update(passphrase.as_bytes());
        h.finalize()
    };
    for i in 0..rounds {
        let mut h = Sha256::new();
        h.update(state);
        h.update(salt);
        h.update(i.to_le_bytes());
        state = h.finalize();
    }

    let enc_key: [u8; 32] = {
        let mut h = Sha256::new();
        h.update(b"enc");
        h.update(state);
        h.finalize().into()
    };
    let mac_key: [u8; 32] = {
        let mut h = Sha256::new();
        h.update(b"mac");
        h.update(state);
        h.finalize().into()
    };
    (enc_key, mac_key)
}

fn keystream_block(enc_key: &[u8; 32], iv: &[u8; 16]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"ro-authority-ctr-v1");
    h.update(enc_key);
    h.update(iv);
    h.update(0u32.to_le_bytes());
    h.finalize().into()
}

fn compute_keyfile_mac(
    mac_key: &[u8; 32],
    salt: &[u8],
    iv: &[u8],
    ciphertext: &[u8],
    public_key_hex: &str,
) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"ro-authority-mac-v1");
    h.update(mac_key);
    h.update(salt);
    h.update(iv);
    h.update(ciphertext);
    h.update(public_key_hex.as_bytes());
    h.finalize().into()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(unix)]
fn set_dir_mode_0700(path: &Path) -> Result<(), AuthorityError> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_dir_mode_0700(_path: &Path) -> Result<(), AuthorityError> {
    Ok(())
}

#[cfg(unix)]
fn set_file_mode_0600(path: &Path) -> Result<(), AuthorityError> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_file_mode_0600(_path: &Path) -> Result<(), AuthorityError> {
    Ok(())
}

/// Passphrase-encrypted local Ed25519 keyfile store (`0700` dir, `0600` keyfiles).
#[derive(Debug, Clone)]
pub struct EncryptedFileKeyStore {
    root_dir: PathBuf,
    passphrase: String,
}

impl EncryptedFileKeyStore {
    pub fn new(root_dir: impl AsRef<Path>, passphrase: impl Into<String>) -> Self {
        Self {
            root_dir: root_dir.as_ref().to_path_buf(),
            passphrase: passphrase.into(),
        }
    }

    pub fn root_dir(&self) -> &Path {
        &self.root_dir
    }

    fn key_path(&self, key_id: &str) -> Result<PathBuf, AuthorityError> {
        validate_key_id(key_id)?;
        Ok(self.root_dir.join(format!("{key_id}.key.json")))
    }

    fn load_signing_key(&self, key_id: &str) -> Result<SigningKey, AuthorityError> {
        let path = self.key_path(key_id)?;
        let record: EncryptedKeyFile = read_json(&path).map_err(|err| AuthorityError::KeyStore {
            detail: format!("failed to read keyfile {}: {err}", path.display()),
        })?;
        if record.schema_version != KEYFILE_SCHEMA_VERSION || record.key_id != key_id {
            return Err(AuthorityError::KeyStore {
                detail: format!("invalid keyfile metadata for {key_id:?}"),
            });
        }
        let salt = hex::decode(&record.salt_hex).map_err(|err| AuthorityError::KeyStore {
            detail: format!("invalid salt hex: {err}"),
        })?;
        let iv_vec = hex::decode(&record.iv_hex).map_err(|err| AuthorityError::KeyStore {
            detail: format!("invalid iv hex: {err}"),
        })?;
        let iv: [u8; 16] = iv_vec
            .try_into()
            .map_err(|_| AuthorityError::KeyStore {
                detail: "invalid iv length".to_string(),
            })?;
        let ciphertext =
            hex::decode(&record.ciphertext_hex).map_err(|err| AuthorityError::KeyStore {
                detail: format!("invalid ciphertext hex: {err}"),
            })?;
        if ciphertext.len() != 32 {
            return Err(AuthorityError::KeyStore {
                detail: "invalid encrypted secret key length".to_string(),
            });
        }
        let stored_mac = hex::decode(&record.mac_hex).map_err(|err| AuthorityError::KeyStore {
            detail: format!("invalid mac hex: {err}"),
        })?;

        let (enc_key, mac_key) =
            derive_enc_and_mac_keys(&self.passphrase, &salt, record.kdf_rounds);
        let expected_mac = compute_keyfile_mac(
            &mac_key,
            &salt,
            &iv,
            &ciphertext,
            &record.public_key_hex,
        );
        if !constant_time_eq(&stored_mac, &expected_mac) {
            return Err(AuthorityError::KeyStore {
                detail: format!("failed to authenticate keyfile {key_id:?} (wrong passphrase or tampered file)"),
            });
        }

        let stream = keystream_block(&enc_key, &iv);
        let mut secret_bytes = [0u8; 32];
        for i in 0..32 {
            secret_bytes[i] = ciphertext[i] ^ stream[i];
        }

        let signing_key = SigningKey::from_bytes(&secret_bytes);
        let derived_pk = hex::encode(signing_key.verifying_key().to_bytes());
        if derived_pk != record.public_key_hex {
            return Err(AuthorityError::KeyStore {
                detail: format!("decrypted key does not match public key for {key_id:?}"),
            });
        }
        Ok(signing_key)
    }
}

impl KeyStore for EncryptedFileKeyStore {
    fn generate_key(&self, key_id: &str) -> Result<String, AuthorityError> {
        let path = self.key_path(key_id)?;
        fs::create_dir_all(&self.root_dir)?;
        set_dir_mode_0700(&self.root_dir)?;

        let mut rng = OsRng;
        let signing_key = SigningKey::generate(&mut rng);
        let public_key_hex = hex::encode(signing_key.verifying_key().to_bytes());

        let mut salt = [0u8; 16];
        let mut iv = [0u8; 16];
        rng.fill_bytes(&mut salt);
        rng.fill_bytes(&mut iv);

        let (enc_key, mac_key) = derive_enc_and_mac_keys(&self.passphrase, &salt, KDF_ROUNDS);
        let stream = keystream_block(&enc_key, &iv);
        let secret_bytes = signing_key.to_bytes();
        let mut ciphertext = [0u8; 32];
        for i in 0..32 {
            ciphertext[i] = secret_bytes[i] ^ stream[i];
        }
        let mac = compute_keyfile_mac(&mac_key, &salt, &iv, &ciphertext, &public_key_hex);

        let record = EncryptedKeyFile {
            schema_version: KEYFILE_SCHEMA_VERSION.to_string(),
            key_id: key_id.to_string(),
            public_key_hex: public_key_hex.clone(),
            kdf_rounds: KDF_ROUNDS,
            salt_hex: hex::encode(salt),
            iv_hex: hex::encode(iv),
            ciphertext_hex: hex::encode(ciphertext),
            mac_hex: hex::encode(mac),
        };
        atomic_write_json(&path, &record)?;
        set_file_mode_0600(&path)?;
        Ok(public_key_hex)
    }

    fn public_key_hex(&self, key_id: &str) -> Result<String, AuthorityError> {
        let path = self.key_path(key_id)?;
        let record: EncryptedKeyFile = read_json(&path).map_err(|err| AuthorityError::KeyStore {
            detail: format!("failed to read keyfile {}: {err}", path.display()),
        })?;
        if record.schema_version != KEYFILE_SCHEMA_VERSION || record.key_id != key_id {
            return Err(AuthorityError::KeyStore {
                detail: format!("invalid keyfile metadata for {key_id:?}"),
            });
        }
        Ok(record.public_key_hex)
    }

    fn sign(&self, key_id: &str, payload: &[u8]) -> Result<String, AuthorityError> {
        let signing_key = self.load_signing_key(key_id)?;
        let signature = signing_key.sign(payload);
        Ok(hex::encode(signature.to_bytes()))
    }

    fn has_key(&self, key_id: &str) -> bool {
        self.key_path(key_id).map(|p| p.exists()).unwrap_or(false)
    }
}

/// Platform OS keychain / Touch ID adapter hook (`ASM-0003`).
pub trait OsKeychainBackend: Send + Sync {
    fn store_secret(
        &self,
        service: &str,
        key_id: &str,
        secret_bytes: &[u8; 32],
    ) -> Result<(), AuthorityError>;
    fn load_secret(&self, service: &str, key_id: &str) -> Result<[u8; 32], AuthorityError>;
    fn has_secret(&self, service: &str, key_id: &str) -> bool;
}

/// `KeyStore` adapter delegating to an `OsKeychainBackend`.
pub struct OsKeychainKeyStore<B: OsKeychainBackend> {
    service: String,
    backend: B,
}

impl<B: OsKeychainBackend> OsKeychainKeyStore<B> {
    pub fn new(service: impl Into<String>, backend: B) -> Self {
        Self {
            service: service.into(),
            backend,
        }
    }
}

impl<B: OsKeychainBackend> KeyStore for OsKeychainKeyStore<B> {
    fn generate_key(&self, key_id: &str) -> Result<String, AuthorityError> {
        validate_key_id(key_id)?;
        let mut rng = OsRng;
        let signing_key = SigningKey::generate(&mut rng);
        self.backend
            .store_secret(&self.service, key_id, &signing_key.to_bytes())?;
        Ok(hex::encode(signing_key.verifying_key().to_bytes()))
    }

    fn public_key_hex(&self, key_id: &str) -> Result<String, AuthorityError> {
        validate_key_id(key_id)?;
        let secret = self.backend.load_secret(&self.service, key_id)?;
        let signing_key = SigningKey::from_bytes(&secret);
        Ok(hex::encode(signing_key.verifying_key().to_bytes()))
    }

    fn sign(&self, key_id: &str, payload: &[u8]) -> Result<String, AuthorityError> {
        validate_key_id(key_id)?;
        let secret = self.backend.load_secret(&self.service, key_id)?;
        let signing_key = SigningKey::from_bytes(&secret);
        Ok(hex::encode(signing_key.sign(payload).to_bytes()))
    }

    fn has_key(&self, key_id: &str) -> bool {
        validate_key_id(key_id).is_ok() && self.backend.has_secret(&self.service, key_id)
    }
}

/// Generates a 128-bit cryptographically random hex nonce (`32` lowercase hex characters).
pub fn generate_nonce() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Validates that `nonce` is either a >=128-bit hex string (>=32 hex chars) or a UUID v4 string.
pub fn is_valid_nonce(nonce: &str) -> bool {
    if nonce.len() >= 32 && nonce.bytes().all(|b| b.is_ascii_hexdigit()) {
        return true;
    }
    // Check canonical UUID format: 8-4-4-4-12 hex chars
    let parts: Vec<&str> = nonce.split('-').collect();
    parts.len() == 5
        && parts[0].len() == 8
        && parts[1].len() == 4
        && parts[2].len() == 4
        && parts[3].len() == 4
        && parts[4].len() == 12
        && parts
            .iter()
            .all(|p| p.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Signs a `PersonSignedToken` using the specified key from `keystore`.
#[allow(clippy::too_many_arguments)]
pub fn sign_person_token(
    keystore: &dyn KeyStore,
    key_id: &str,
    approver_id: impl Into<String>,
    role: impl Into<String>,
    action_digest: impl Into<String>,
    issued_at: u64,
    expires_at: u64,
    nonce: impl Into<String>,
) -> Result<PersonSignedToken, AuthorityError> {
    let public_key_hex = keystore.public_key_hex(key_id)?;
    let mut token = PersonSignedToken {
        schema_version: CONTRACT_SCHEMA_VERSION.to_string(),
        approver_id: approver_id.into(),
        role: role.into(),
        action_digest: action_digest.into(),
        issued_at,
        expires_at,
        nonce: nonce.into(),
        public_key_hex,
        signature_hex: String::new(),
    };
    let payload = token
        .canonical_signing_payload()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    token.signature_hex = keystore.sign(key_id, &payload)?;
    token
        .validate()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    Ok(token)
}

/// Signs a `SuiteSessionToken` over `claims` using the issuer key in `keystore`.
pub fn sign_suite_session_token(
    keystore: &dyn KeyStore,
    key_id: &str,
    claims: SuiteSessionClaims,
) -> Result<SuiteSessionToken, AuthorityError> {
    claims
        .validate()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    let payload = claims
        .canonical_signing_payload()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    let signature_hex = keystore.sign(key_id, &payload)?;
    let token = SuiteSessionToken {
        claims,
        signature_hex,
    };
    token
        .validate()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    Ok(token)
}

/// Signs an `AuthorityPolicy`'s canonical body in-place using `key_id` from `keystore`.
pub fn sign_authority_policy(
    keystore: &dyn KeyStore,
    key_id: &str,
    policy: &mut AuthorityPolicy,
) -> Result<(), AuthorityError> {
    let payload = policy
        .canonical_signing_payload()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    policy.policy_signature_hex = keystore.sign(key_id, &payload)?;
    policy
        .validate()
        .map_err(|err| AuthorityError::token_invalid(err.to_string()))?;
    Ok(())
}

/// Strictly verifies a hex-encoded Ed25519 signature against a hex-encoded 32-byte public key.
pub fn verify_ed25519_hex(
    public_key_hex: &str,
    payload: &[u8],
    signature_hex: &str,
) -> Result<(), AuthorityError> {
    let pk_bytes = hex::decode(public_key_hex)
        .map_err(|err| AuthorityError::token_invalid(format!("invalid public key hex: {err}")))?;
    let pk_arr: [u8; 32] = pk_bytes.try_into().map_err(|_| {
        AuthorityError::token_invalid("public key must be 32 bytes (64 hex chars)")
    })?;
    let verifying_key = VerifyingKey::from_bytes(&pk_arr)
        .map_err(|err| AuthorityError::token_invalid(format!("invalid Ed25519 public key: {err}")))?;

    let sig_bytes = hex::decode(signature_hex)
        .map_err(|err| AuthorityError::token_invalid(format!("invalid signature hex: {err}")))?;
    let sig_arr: [u8; 64] = sig_bytes.try_into().map_err(|_| {
        AuthorityError::token_invalid("signature must be 64 bytes (128 hex chars)")
    })?;
    let signature = Signature::from_bytes(&sig_arr);

    verifying_key
        .verify_strict(payload, &signature)
        .map_err(|err| {
            AuthorityError::token_invalid(format!("Ed25519 signature verification failed: {err}"))
        })
}
