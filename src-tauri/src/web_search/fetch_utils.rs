use crate::web_search::fetch_cache;
use crate::web_search::fetch_types::{FetchError, FetchedPage, MAX_BODY_BYTES, MIN_CONTENT_CHARS};
pub(crate) use crate::web_search::fetch_types::FetchIoError;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::hash::Hash;
use std::time::{Duration, Instant};

/// A server-supplied Retry-After, when it is a plain number of seconds.
/// Unsupported formats are ignored so callers fall back to local backoff.
pub(crate) fn retry_after(response: &reqwest::Response) -> Option<Duration> {
    response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .map(Duration::from_secs)
}

pub(crate) fn backoff(attempt: u32) -> Duration {
    Duration::from_millis(250u64 << attempt.min(3))
}

/// A server-supplied Retry-After must not pin a Tauri task for minutes/hours.
pub(crate) const MAX_RETRY_DELAY: Duration = Duration::from_secs(1);

const TTL_CACHE_MAX_ENTRIES: usize = 128;

/// Small in-memory cache shared by the direct-source searches and the SERP
/// cache. Expired entries are evicted on write, and the cache is capped so a
/// long-lived desktop session cannot grow it without bound.
pub(crate) struct TtlCache<K, V> {
    entries: Mutex<HashMap<K, (V, Instant)>>,
    ttl: Duration,
}

impl<K: Eq + Hash, V> TtlCache<K, V> {
    pub(crate) fn new(ttl: Duration) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            ttl,
        }
    }
}

impl<K: Eq + Hash, V: Clone> TtlCache<K, V> {
    pub(crate) fn get(&self, key: &K) -> Option<V> {
        self.entries.lock().get(key).and_then(|(value, fetched_at)| {
            if fetched_at.elapsed() <= self.ttl {
                Some(value.clone())
            } else {
                None
            }
        })
    }

    pub(crate) fn insert(&self, key: K, value: V) {
        let mut guard = self.entries.lock();
        guard.retain(|_, (_, fetched_at)| fetched_at.elapsed() <= self.ttl);
        if guard.len() >= TTL_CACHE_MAX_ENTRIES {
            guard.clear();
        }
        guard.insert(key, (value, Instant::now()));
    }
}

/// Byte index after at most `max_chars` Unicode scalars (always on a char boundary).
pub(crate) fn byte_index_at_char_limit(text: &str, max_chars: usize) -> usize {
    match text.char_indices().nth(max_chars) {
        Some((idx, _)) => idx,
        None => text.len(),
    }
}

pub(crate) fn truncate_at_sentence_boundary(text: &str, max_chars: usize) -> String {
    let cut_byte = byte_index_at_char_limit(text, max_chars);
    if cut_byte >= text.len() {
        return text.to_string();
    }
    let window_start = byte_index_at_char_limit(text, max_chars.saturating_sub(200));
    let window = &text[window_start..cut_byte];
    let final_cut = if let Some(idx) = window.rfind(['.', '!', '?']) {
        // Sentence punctuation is ASCII, so idx + 1 stays on a char boundary.
        window_start + idx + 1
    } else {
        cut_byte
    };
    text[..final_cut].to_string()
}

pub(crate) fn deadline_remaining(deadline: Option<Instant>) -> Option<Duration> {
    deadline.map(|d| d.saturating_duration_since(Instant::now()))
}

/// Cooperative cancellation check for long CPU-bound loops. `spawn_blocking`
/// tasks cannot be force-aborted, so they must poll this themselves.
pub(crate) fn is_cancelled(deadline: Option<Instant>) -> bool {
    deadline.is_some_and(|d| d <= Instant::now())
}

/// Read the response body in streaming chunks, enforcing the cap while reading
/// instead of buffering an unbounded body first. Also re-checks the deadline
/// between chunks so a slow-drip response cannot outlive the batch budget.
pub(crate) async fn read_body_capped(
    response: &mut reqwest::Response,
    max_bytes: usize,
    deadline: Option<Instant>,
) -> Result<Vec<u8>, FetchIoError> {
    if let Some(len) = response.content_length() {
        if len > max_bytes as u64 {
            return Err(FetchError::io(
                "too_large",
                format!(
                    "Response exceeds {} MB (Content-Length)",
                    max_bytes / (1024 * 1024)
                ),
            ));
        }
    }

    let reserve = response
        .content_length()
        .and_then(|len| usize::try_from(len).ok())
        .unwrap_or(0)
        .min(max_bytes);
    let mut bytes = Vec::with_capacity(reserve);
    let chunk_timeout = Duration::from_secs(10);

    loop {
        if is_cancelled(deadline) {
            return Err(FetchError::io("timeout", "Fetch time budget exhausted"));
        }
        let effective = deadline_remaining(deadline)
            .map(|remaining| remaining.min(chunk_timeout))
            .unwrap_or(chunk_timeout);
        let chunk = match tokio::time::timeout(effective, response.chunk()).await {
            Ok(Ok(Some(chunk))) => chunk,
            Ok(Ok(None)) => break,
            Ok(Err(e)) => {
                return Err(FetchError::io(
                    "network",
                    format!("Failed to read body: {e}"),
                ))
            }
            Err(_) => {
                return Err(FetchError::io(
                    "timeout",
                    "Timed out while reading response body",
                ))
            }
        };
        if chunk.len() > max_bytes.saturating_sub(bytes.len()) {
            return Err(FetchError::io(
                "too_large",
                format!(
                    "Response exceeds {} MB",
                    MAX_BODY_BYTES / (1024 * 1024)
                ),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// Decode bytes as UTF-8 without an extra allocation for the common (valid)
/// case; `String::from_utf8_lossy(...).to_string()` always copies.
pub(crate) fn decode_utf8_lossy(bytes: Vec<u8>) -> String {
    match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => String::from_utf8_lossy(error.as_bytes()).into_owned(),
    }
}

pub(crate) fn contains_ole_compound_signature(bytes: &[u8]) -> bool {
    const SIG: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    // The signature lives in the OLE header; scanning tens of megabytes of
    // body bytes for it is pure waste (and was done on an async worker).
    bytes.len() >= SIG.len() && bytes[..SIG.len()] == SIG
}

pub(crate) fn is_zip_archive(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0x50 && bytes[1] == 0x4B
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DocumentKind {
    /// Inspect the body signature to decide.
    Auto,
    Pdf,
    Office,
    Epub,
    Html,
}

/// Classify a body using cheap hints (content-type / URL) first, falling back
/// to magic bytes. Called from a blocking thread so the signature scan never
/// runs on the async runtime.
pub(crate) fn detect_document_kind(bytes: &[u8], hint: DocumentKind) -> DocumentKind {
    if hint != DocumentKind::Auto {
        return hint;
    }
    if bytes.len() >= 4 && &bytes[..4] == b"%PDF" {
        DocumentKind::Pdf
    } else if contains_ole_compound_signature(bytes) || is_zip_archive(bytes) {
        DocumentKind::Office
    } else {
        DocumentKind::Html
    }
}

pub(crate) fn url_has_extension(url_str: &str, ext: &str) -> bool {
    let lower = url_str.to_lowercase();
    lower.ends_with(ext)
        || lower.contains(&format!("{ext}?"))
        || lower.contains(&format!("{ext}#"))
        || lower.contains(&format!("{ext}&"))
}

pub(crate) fn is_legacy_office_url(url_str: &str) -> bool {
    (url_has_extension(url_str, ".doc") && !url_has_extension(url_str, ".docx"))
        || (url_has_extension(url_str, ".ppt") && !url_has_extension(url_str, ".pptx"))
        || (url_has_extension(url_str, ".xls") && !url_has_extension(url_str, ".xlsx"))
}

/// Heuristic for UTF-8 lossy decoding of binary payloads (Office OLE, compressed blobs, etc.).
pub(crate) fn is_low_quality_extracted_text(text: &str) -> bool {
    let sample: Vec<char> = text.chars().take(8000).collect();
    if sample.len() < MIN_CONTENT_CHARS {
        return false;
    }
    let len = sample.len();
    let replacement = sample.iter().filter(|&&c| c == '\u{FFFD}').count();
    let controls = sample
        .iter()
        .filter(|&&c| c.is_control() && c != '\n' && c != '\r' && c != '\t')
        .count();
    replacement * 100 / len >= 12 || controls * 100 / len >= 8
}

pub(crate) async fn run_blocking_extraction<F>(url: &str, f: F) -> FetchedPage
where
    F: FnOnce() -> FetchedPage + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(f).await {
        Ok(page) => page,
        Err(e) => transient_error_page(
            url,
            "extraction",
            &format!("Document extraction task failed: {e}"),
        ),
    }
}

pub(crate) fn make_error_page(
    url: &str,
    max_chars: usize,
    status: &str,
    reason: &str,
    cache_dir: &std::path::Path,
) -> FetchedPage {
    // Timeouts and network blips say nothing about the page itself, so remember
    // them only briefly instead of poisoning the URL for a full day.
    let ttl_secs = match status {
        "timeout" | "network" | "retry" => 5 * 60,
        _ => 24 * 60 * 60,
    };
    let entry = fetch_cache::CachedEntry {
        url: url.to_string(),
        fetched_at_unix: fetch_cache::now_unix(),
        ttl_secs,
        status: status.to_string(),
        title: None,
        content: None,
        error_reason: Some(reason.to_string()),
        max_chars,
    };
    if let Err(e) = fetch_cache::write(url, max_chars, &entry, cache_dir) {
        eprintln!("[web_fetch] cache write failed: {e}");
    }
    transient_error_page(url, status, reason)
}

/// Error response without writing to cache (used for YouTube where retries are expected).
pub(crate) fn transient_error_page(url: &str, status: &str, reason: &str) -> FetchedPage {
    FetchedPage {
        url: url.to_string(),
        status: status.to_string(),
        title: None,
        content: None,
        error_reason: Some(reason.to_string()),
        source_type: None,
        extraction_method: None,
    }
}

pub(crate) fn is_office_content_type(ct: &str) -> bool {
    ct.contains("officedocument.wordprocessingml")
        || ct.contains("officedocument.presentationml")
        || ct.contains("officedocument.spreadsheetml")
        || ct.contains("msword")
        || ct.contains("ms-powerpoint")
        || ct.contains("ms-excel")
}

pub(crate) fn is_epub_content_type(ct: &str) -> bool {
    ct.contains("epub+zip") || ct.contains("epub")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf8_without_needless_copy_for_valid_text() {
        let original = "héllo — 世界".to_string();
        let bytes = original.as_bytes().to_vec();
        let original_ptr = bytes.as_ptr();
        let decoded = decode_utf8_lossy(bytes);
        assert_eq!(decoded, original);
        assert_eq!(decoded.as_ptr(), original_ptr);

        let invalid = vec![0xf0, 0x9f, 0x98]; // truncated emoji
        assert_eq!(decode_utf8_lossy(invalid), "\u{fffd}");
    }

    #[test]
    fn detects_document_kinds_from_signature_and_hints() {
        let ole = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0, 0];
        assert_eq!(
            detect_document_kind(&ole, DocumentKind::Auto),
            DocumentKind::Office
        );
        assert_eq!(
            detect_document_kind(b"%PDF-1.7 rest", DocumentKind::Auto),
            DocumentKind::Pdf
        );
        assert_eq!(
            detect_document_kind(b"PK\x03\x04 rest", DocumentKind::Auto),
            DocumentKind::Office
        );
        assert_eq!(
            detect_document_kind(b"<html>hi</html>", DocumentKind::Auto),
            DocumentKind::Html
        );
        assert_eq!(
            detect_document_kind(b"<html>hi</html>", DocumentKind::Epub),
            DocumentKind::Epub
        );
    }

    #[test]
    fn truncation_never_splits_a_multibyte_character() {
        let text = "α".repeat(400);
        let cut = truncate_at_sentence_boundary(&text, 10);
        assert_eq!(cut.chars().count(), 10);
        assert!(cut.chars().all(|c| c == 'α'));
    }

    #[test]
    fn detects_expired_deadlines() {
        assert!(!is_cancelled(None));
        assert!(!is_cancelled(Some(Instant::now() + Duration::from_secs(1))));
        assert!(is_cancelled(Some(Instant::now() - Duration::from_secs(1))));
    }
}
