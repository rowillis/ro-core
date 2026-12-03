//! Durable local `.ro/` store, OS kernel FD locks, SQLite WAL index, and strict zip validation.

pub use suite_contracts;

pub mod archive;
pub mod atomic;
pub mod contracts;
pub mod error;
pub mod index;
pub mod lock;
pub mod safe_fs;
pub mod store;
mod unicode_nfd;

#[cfg(test)]
mod tests {
    #[test]
    fn suite_contracts_schema_version_is_pinned() {
        assert_eq!(suite_contracts::CONTRACT_SCHEMA_VERSION, "0.1.0");
    }
}
