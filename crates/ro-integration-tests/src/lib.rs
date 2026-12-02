//! Test-only cross-platform and `gdd-v2` `32.1.3` parity integration suite (`CMP-06`, `CON-02`, `CON-06`).
//!
//! Never depended upon by production binaries (`ro-cli`, `ro-mcp`).

use ro_core::clock::Clock;

/// Deterministic test-only clock exported strictly by `crates/ro-integration-tests` (`CON-02`, `SC-0003`).
///
/// Production crates compile `Clock` + `SystemClock` only; `FixedClock` never exists in
/// non-test production binaries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FixedClock {
    now_unix_secs: u64,
}

impl FixedClock {
    pub const fn new(now_unix_secs: u64) -> Self {
        Self { now_unix_secs }
    }

    pub fn advance(&mut self, delta_secs: u64) {
        self.now_unix_secs = self.now_unix_secs.saturating_add(delta_secs);
    }
}

impl Clock for FixedClock {
    fn now_unix_secs(&self) -> u64 {
        self.now_unix_secs
    }
}
