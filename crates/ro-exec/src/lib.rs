//! `CON-03` zero-shell subprocess runner, environment allowlist, Windows PATH/shim
//! resolution, `https://`-only URL launcher, `0700`/`0600` scratch isolation, and
//! unified read-only rung gate.

pub mod env;
pub mod error;
pub mod readonly;
pub mod runner;
pub mod scratch;
pub mod url;
pub mod windows_path;
