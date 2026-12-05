//! Durable file writes shared by snapshot and cache persistence.
//!
//! Every write goes through a flushed temporary file before it is committed,
//! so a crash never leaves a partially written primary or recovery copy.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// How the temporary file is committed once it has been flushed.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WriteMode {
    /// The previous primary becomes the backup, then the new temp file is
    /// committed. A failed commit restores the rotated backup.
    Rotate,
    /// Write the same revision to both primary and backup, committing the
    /// recovery copy first so it always selects the newer revision.
    Mirror,
    /// Replace the primary without touching the backup.
    Replace,
}

/// `<path>.bak` — the recovery copy of `path`.
pub fn backup_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.bak", path.display()))
}

/// `<path>.tmp` — the staged write for `path`.
pub fn temp_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.tmp", path.display()))
}

fn write_temp(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::File::create(path).map_err(|error| error.to_string())?;
    file.write_all(bytes).map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())?;
    Ok(())
}

/// Write `bytes` to `path` atomically according to `mode`.
pub fn write(path: &Path, bytes: &[u8], mode: WriteMode) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }

    let backup = backup_path(path);
    let temporary = temp_path(path);

    match mode {
        WriteMode::Rotate => {
            write_temp(&temporary, bytes)?;

            if backup.exists() {
                fs::remove_file(&backup).map_err(|error| error.to_string())?;
            }
            if path.exists() {
                fs::rename(path, &backup).map_err(|error| error.to_string())?;
            }

            if let Err(error) = fs::rename(&temporary, path) {
                if !path.exists() && backup.exists() {
                    let _ = fs::rename(&backup, path);
                }
                let _ = fs::remove_file(&temporary);
                return Err(error.to_string());
            }
            Ok(())
        }
        WriteMode::Mirror => {
            write_temp(&temporary, bytes)?;
            let backup_temporary = temp_path(&backup);
            if let Err(error) = write_temp(&backup_temporary, bytes) {
                let _ = fs::remove_file(&temporary);
                return Err(error);
            }

            // For restrictive changes the recovery copy is updated first. If
            // the second rename fails, recovery still selects the newer data.
            if backup.exists() {
                if let Err(error) = fs::remove_file(&backup) {
                    let _ = fs::remove_file(&temporary);
                    let _ = fs::remove_file(&backup_temporary);
                    return Err(error.to_string());
                }
            }
            if let Err(error) = fs::rename(&backup_temporary, &backup) {
                let _ = fs::remove_file(&temporary);
                let _ = fs::remove_file(&backup_temporary);
                return Err(error.to_string());
            }
            if path.exists() {
                if let Err(error) = fs::remove_file(path) {
                    let _ = fs::remove_file(&temporary);
                    return Err(error.to_string());
                }
            }
            if let Err(error) = fs::rename(&temporary, path) {
                let _ = fs::remove_file(&temporary);
                return Err(error.to_string());
            }
            Ok(())
        }
        WriteMode::Replace => {
            write_temp(&temporary, bytes)?;
            if let Err(error) = fs::rename(&temporary, path) {
                let _ = fs::remove_file(&temporary);
                return Err(error.to_string());
            }
            Ok(())
        }
    }
}
