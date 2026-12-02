//! Durable local `.ro/` store, OS kernel FD locks, SQLite WAL index, and strict zip validation.

pub use suite_contracts;

#[cfg(test)]
mod tests {
    #[test]
    fn suite_contracts_schema_version_is_pinned() {
        assert_eq!(suite_contracts::CONTRACT_SCHEMA_VERSION, "0.1.0");
    }
}
