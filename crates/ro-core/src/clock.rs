//! Production `Clock` trait re-export (`SystemClock` in production; `FixedClock` strictly `#[cfg(test)]`).

pub use ro_authority::clock::{Clock, SystemClock};

/// Formats a Unix timestamp in seconds as canonical UTC RFC 3339 (`YYYY-MM-DDTHH:MM:SSZ`).
pub fn format_unix_secs_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let sod = secs % 86_400;
    let hour = sod / 3_600;
    let minute = (sod % 3_600) / 60;
    let second = sod % 60;

    // Howard Hinnant's civil-from-days algorithm (Gregorian calendar, epoch 1970-01-01).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Returns the current clock time formatted as canonical UTC RFC 3339.
pub fn now_iso8601(clock: &dyn Clock) -> String {
    format_unix_secs_utc(clock.now_unix_secs())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_known_utc_timestamps_deterministically() {
        assert_eq!(format_unix_secs_utc(0), "1970-01-01T00:00:00Z");
        // 2026-12-02T14:15:30Z
        let clock = FixedClock::new(1_796_220_930);
        assert_eq!(now_iso8601(&clock), "2026-12-02T14:15:30Z");
    }
}
