use super::fetch_types::{FetchedPage, PageEvidence};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CACHE_CAP_BYTES: u64 = 50 * 1024 * 1024;
const PRUNE_INTERVAL: Duration = Duration::from_secs(5 * 60);
const WRITES_BETWEEN_PRUNES: u32 = 24;

static WRITES_SINCE_PRUNE: AtomicU32 = AtomicU32::new(0);
static PRUNE_RUNNING: AtomicBool = AtomicBool::new(false);

fn last_prune() -> &'static Mutex<Instant> {
    static LAST: OnceLock<Mutex<Instant>> = OnceLock::new();
    LAST.get_or_init(|| Mutex::new(Instant::now() - PRUNE_INTERVAL))
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CachedEntry {
    pub url: String,
    pub fetched_at_unix: i64,
    pub ttl_secs: i64,
    pub status: String,
    pub title: Option<String>,
    pub content: Option<String>,
    pub error_reason: Option<String>,
    #[serde(default)]
    pub max_chars: usize,
    #[serde(flatten)]
    pub evidence: PageEvidence,
}

impl CachedEntry {
    pub(crate) fn into_page(self) -> FetchedPage {
        FetchedPage {
            url: self.url,
            status: self.status,
            title: self.title,
            content: self.content,
            error_reason: self.error_reason,
            evidence: self.evidence,
        }
    }
}

#[derive(Serialize)]
pub struct CacheStats {
    pub entries: usize,
    pub total_bytes: u64,
}

fn ensure_dir(dir: &Path) -> Result<(), String> {
    if !dir.exists() {
        fs::create_dir_all(dir).map_err(|e| format!("Failed to create cache dir: {e}"))?;
    }
    Ok(())
}

fn key_path(url: &str, max_chars: usize, dir: &Path) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(b"evidence-v2|");
    hasher.update(url.as_bytes());
    hasher.update(b"|mc|");
    hasher.update(max_chars.to_le_bytes());
    let digest = hasher.finalize();
    let hash: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    dir.join(format!("{hash}.json"))
}

pub(crate) fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn read(url: &str, max_chars: usize, cache_dir: &Path) -> Option<CachedEntry> {
    if cache_dir.as_os_str().is_empty() {
        return None;
    }
    let path = key_path(url, max_chars, cache_dir);
    let raw = fs::read_to_string(&path).ok()?;
    let entry: CachedEntry = serde_json::from_str(&raw).ok()?;

    let expires_at = entry.fetched_at_unix.saturating_add(entry.ttl_secs.max(0));
    if now_unix() >= expires_at {
        let _ = fs::remove_file(&path);
        return None;
    }

    Some(entry)
}

pub fn write(
    url: &str,
    max_chars: usize,
    entry: &CachedEntry,
    cache_dir: &Path,
) -> Result<(), String> {
    if cache_dir.as_os_str().is_empty() {
        return Ok(());
    }
    ensure_dir(cache_dir)?;
    let path = key_path(url, max_chars, cache_dir);
    let json = serde_json::to_string(entry).map_err(|e| e.to_string())?;
    crate::shared::fs_atomic::write(
        &path,
        json.as_bytes(),
        crate::shared::fs_atomic::WriteMode::Replace,
    )
    .map_err(|e| format!("Failed to write cache entry: {e}"))?;
    maybe_schedule_prune(cache_dir);
    Ok(())
}

pub(crate) fn store_success(page: &FetchedPage, max_chars: usize, ttl_secs: i64, cache_dir: &Path) {
    let entry = CachedEntry {
        url: page.url.clone(),
        fetched_at_unix: now_unix(),
        ttl_secs,
        status: page.status.clone(),
        title: page.title.clone(),
        content: page.content.clone(),
        error_reason: None,
        max_chars,
        evidence: page.evidence.clone(),
    };
    if let Err(error) = write(&page.url, max_chars, &entry, cache_dir) {
        eprintln!("[web_fetch] cache write failed: {error}");
    }
}

/// A full `read_dir` + metadata sweep on every write is wasteful and used to
/// run synchronously on tokio workers. Prune at most once per interval and do
/// the scan on a short-lived background thread instead.
fn maybe_schedule_prune(cache_dir: &Path) {
    if WRITES_SINCE_PRUNE.fetch_add(1, Ordering::Relaxed) + 1 < WRITES_BETWEEN_PRUNES {
        return;
    }

    let Ok(mut last) = last_prune().lock() else {
        return;
    };
    if last.elapsed() < PRUNE_INTERVAL {
        return;
    }
    *last = Instant::now();
    drop(last);

    if PRUNE_RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    WRITES_SINCE_PRUNE.store(0, Ordering::Relaxed);

    let dir = cache_dir.to_path_buf();
    let spawned = std::thread::Builder::new()
        .name("veyra-cache-prune".into())
        .spawn(move || {
            prune_to_cap(&dir);
            PRUNE_RUNNING.store(false, Ordering::Release);
        });
    if spawned.is_err() {
        PRUNE_RUNNING.store(false, Ordering::Release);
    }
}

pub fn clear(cache_dir: &Path) -> Result<(), String> {
    if cache_dir.exists() {
        let entries =
            fs::read_dir(cache_dir).map_err(|e| format!("Failed to read cache dir: {e}"))?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                let _ = fs::remove_file(&path);
            }
        }
    }
    Ok(())
}

pub fn stats(cache_dir: &Path) -> CacheStats {
    if !cache_dir.exists() {
        return CacheStats {
            entries: 0,
            total_bytes: 0,
        };
    }
    let mut entries = 0usize;
    let mut total_bytes = 0u64;
    if let Ok(read_dir) = fs::read_dir(cache_dir) {
        for entry in read_dir.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                entries += 1;
                if let Ok(meta) = entry.metadata() {
                    total_bytes += meta.len();
                }
            }
        }
    }
    CacheStats {
        entries,
        total_bytes,
    }
}

fn prune_to_cap(cache_dir: &Path) {
    if !cache_dir.exists() {
        return;
    }
    let Ok(read_dir) = fs::read_dir(cache_dir) else {
        return;
    };

    let mut paths: Vec<(PathBuf, u64)> = Vec::new();
    let mut total: u64 = 0;
    for entry in read_dir.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        total += size;
        paths.push((path, size));
    }

    if total <= CACHE_CAP_BYTES {
        return;
    }

    let mut files: Vec<(PathBuf, i64, u64)> = paths
        .into_iter()
        .map(|(path, size)| {
            let fetched_at = fs::read_to_string(&path)
                .ok()
                .and_then(|raw| serde_json::from_str::<CachedEntry>(&raw).ok())
                .map(|parsed| parsed.fetched_at_unix)
                .unwrap_or(i64::MAX);
            (path, fetched_at, size)
        })
        .collect();

    files.sort_by_key(|(_, fetched_at, _)| *fetched_at);
    for (path, _, size) in files {
        if total <= CACHE_CAP_BYTES {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}
