//! Reusable snapshot persistence for conversations and memory.
//!
//! Both feature areas keep a primary JSON file plus a rotated recovery copy.
//! This module owns the read/candidate shape and the write modes so the two
//! callers cannot drift apart. The actual durable file commit lives in
//! [`crate::shared::fs_atomic`].

use std::fs;
use std::path::{Path, PathBuf};

use crate::shared::fs_atomic::{self, WriteMode};

pub const MAX_CONVERSATIONS_JSON_BYTES: usize = 50 * 1024 * 1024;
pub const MAX_MEMORY_JSON_BYTES: usize = 4 * 1024 * 1024;

/// The newest readable revision from each recovery slot, with any reason the
/// slot could not be used. Serialized with camelCase for Tauri commands.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotCandidates {
    pub primary: Option<String>,
    pub backup: Option<String>,
    pub primary_error: Option<String>,
    pub backup_error: Option<String>,
}

/// Paths and limits for one primary/backup snapshot pair.
pub struct SnapshotStore {
    pub primary: PathBuf,
    pub backup: PathBuf,
    pub temp: PathBuf,
    pub max_bytes: usize,
    pub label: &'static str,
}

impl SnapshotStore {
    pub fn new(
        primary: PathBuf,
        backup: PathBuf,
        temp: PathBuf,
        max_bytes: usize,
        label: &'static str,
    ) -> Self {
        Self {
            primary,
            backup,
            temp,
            max_bytes,
            label,
        }
    }

    /// Check the size limit and JSON syntax before a snapshot is persisted.
    pub fn validate_json(&self, payload: &str) -> Result<(), String> {
        if payload.len() > self.max_bytes {
            return Err(format!(
                "{} payload exceeds {} MB limit",
                self.label,
                self.max_bytes / (1024 * 1024)
            ));
        }
        serde_json::from_str::<serde_json::Value>(payload).map_err(|error| error.to_string())?;
        Ok(())
    }

    /// Read both recovery slots. A missing or unreadable slot is reported
    /// instead of failing the whole load, so callers can fall back to the
    /// other candidate.
    pub fn load_pair(&self) -> SnapshotCandidates {
        let (primary, primary_error) =
            read_optional_file(&self.primary, self.max_bytes, self.label);
        let (backup, backup_error) = read_optional_file(&self.backup, self.max_bytes, self.label);
        SnapshotCandidates {
            primary,
            backup,
            primary_error,
            backup_error,
        }
    }

    /// Flush and commit `contents` using the requested recovery strategy.
    pub fn save_atomic(&self, contents: &str, mode: WriteMode) -> Result<(), String> {
        // Repair writes recover the backup as the newest valid copy. Drop the
        // corrupt primary first, but leave the backup in place until the new
        // primary has been committed.
        if mode == WriteMode::Replace && self.primary.exists() {
            fs::remove_file(&self.primary).map_err(|error| error.to_string())?;
        }
        fs_atomic::write(&self.primary, contents.as_bytes(), mode)
    }
}

fn read_optional_file(
    path: &Path,
    max_bytes: usize,
    label: &str,
) -> (Option<String>, Option<String>) {
    if !path.exists() {
        return (None, None);
    }
    if let Ok(metadata) = fs::metadata(path) {
        if metadata.len() > max_bytes as u64 {
            return (
                None,
                Some(format!(
                    "{} exceeds the {} MB {label} snapshot limit",
                    path.display(),
                    max_bytes / (1024 * 1024)
                )),
            );
        }
    }
    match fs::read_to_string(path) {
        Ok(contents) => (Some(contents), None),
        Err(error) => (None, Some(error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_dir() -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock before Unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!("veyra-conversation-storage-{nonce}"))
    }

    fn conversation_store(dir: &Path) -> SnapshotStore {
        SnapshotStore::new(
            dir.join("conversations.json"),
            dir.join("conversations.json.bak"),
            dir.join("conversations.json.tmp"),
            MAX_CONVERSATIONS_JSON_BYTES,
            "conversation",
        )
    }

    fn memory_store(dir: &Path) -> SnapshotStore {
        SnapshotStore::new(
            dir.join("memory.json"),
            dir.join("memory.json.bak"),
            dir.join("memory.json.tmp"),
            MAX_MEMORY_JSON_BYTES,
            "memory",
        )
    }

    #[test]
    fn atomic_snapshot_write_rotates_the_previous_primary_to_backup() {
        let dir = unique_test_dir();
        let store = conversation_store(&dir);
        store
            .save_atomic(r#"{"version":1}"#, WriteMode::Rotate)
            .expect("write first snapshot");
        store
            .save_atomic(r#"{"version":2}"#, WriteMode::Rotate)
            .expect("write second snapshot");

        assert_eq!(
            fs::read_to_string(store.primary).expect("read primary"),
            r#"{"version":2}"#
        );
        assert_eq!(
            fs::read_to_string(store.backup).expect("read backup"),
            r#"{"version":1}"#
        );
        assert!(!store.temp.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn memory_snapshot_writes_have_a_separate_atomic_backup() {
        let dir = unique_test_dir();
        let store = memory_store(&dir);
        store
            .save_atomic(r#"{"version":1,"revision":1}"#, WriteMode::Rotate)
            .expect("write first memory snapshot");
        store
            .save_atomic(r#"{"version":1,"revision":2}"#, WriteMode::Rotate)
            .expect("write second memory snapshot");

        assert_eq!(
            fs::read_to_string(&store.primary).expect("read memory primary"),
            r#"{"version":1,"revision":2}"#
        );
        assert_eq!(
            fs::read_to_string(&store.backup).expect("read memory backup"),
            r#"{"version":1,"revision":1}"#
        );
        assert!(!store.temp.exists());
        assert!(!fs_atomic::temp_path(&store.backup).exists());
        assert!(!dir.join("conversations.json").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn memory_repair_preserves_the_recovered_backup() {
        let dir = unique_test_dir();
        fs::create_dir_all(&dir).expect("create test directory");
        let store = memory_store(&dir);
        fs::write(&store.primary, "corrupt primary").expect("write corrupt primary");
        fs::write(&store.backup, "valid recovered backup").expect("write valid backup");
        store
            .save_atomic("repaired primary", WriteMode::Replace)
            .expect("repair primary");

        assert_eq!(
            fs::read_to_string(&store.primary).expect("read repaired primary"),
            "repaired primary"
        );
        assert_eq!(
            fs::read_to_string(&store.backup).expect("read recovered backup"),
            "valid recovered backup"
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn restrictive_memory_save_replaces_both_recovery_copies() {
        let dir = unique_test_dir();
        let store = memory_store(&dir);
        store
            .save_atomic("old encrypted snapshot", WriteMode::Rotate)
            .expect("write initial snapshot");
        store
            .save_atomic("restricted encrypted snapshot", WriteMode::Mirror)
            .expect("write restrictive snapshot");

        assert_eq!(
            fs::read_to_string(&store.primary).expect("read primary"),
            "restricted encrypted snapshot"
        );
        assert_eq!(
            fs::read_to_string(&store.backup).expect("read backup"),
            "restricted encrypted snapshot"
        );
        assert!(!store.temp.exists());
        assert!(!fs_atomic::temp_path(&store.backup).exists());
        let _ = fs::remove_dir_all(dir);
    }
}
