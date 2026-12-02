//! Production `Clock` trait (`SystemClock` only in non-test builds; `FixedClock` strictly `#[cfg(test)]`).

use std::time::{SystemTime, UNIX_EPOCH};

/// Wall-clock time source for approval token expiration and receipt timestamps.
pub trait Clock: Send + Sync {
    fn now_unix_secs(&self) -> u64;
}

/// Real system clock backed by `std::time::SystemTime`.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_unix_secs(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }
}

#[cfg(test)]
#[derive(Debug, Clone, Copy)]
pub struct FixedClock {
    now: u64,
}

#[cfg(test)]
impl FixedClock {
    pub const fn new(now: u64) -> Self {
        Self { now }
    }
}

#[cfg(test)]
impl Clock for FixedClock {
    fn now_unix_secs(&self) -> u64 {
        self.now
    }
}
