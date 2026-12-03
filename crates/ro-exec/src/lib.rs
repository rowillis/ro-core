//! `CON-03` zero-shell subprocess runner, environment allowlist, Windows PATH/shim
//! resolution, `https://`-only URL launcher, `0700`/`0600` scratch isolation, unified
//! read-only rung gate, and `CON-04` SHA-256 config pinning + HTTPS/loopback endpoint
//! probe guard.

pub mod config_pin;
pub mod endpoint;
pub mod env;
pub mod error;
pub mod readonly;
pub mod runner;
pub mod scratch;
pub mod url;
pub mod windows_path;
// governs: B-6e2d990a
pub mod workspace_guard;
