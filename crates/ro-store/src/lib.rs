//! Durable local `.ro/` store, OS kernel FD locks, SQLite WAL index, and strict zip validation.
// governs: B-6da78d5f

pub use suite_contracts;

pub mod archive;
pub mod atomic;
pub mod contracts;
pub mod error;
pub mod index;
pub mod lock;
pub mod plan_md;
pub mod safe_fs;
pub mod store;
pub mod unicode_nfc;
mod unicode_nfd;

#[cfg(test)]
mod tests {
    #[test]
    fn suite_contracts_schema_version_is_pinned() {
        assert_eq!(suite_contracts::CONTRACT_SCHEMA_VERSION, "0.1.0");
    }
}
