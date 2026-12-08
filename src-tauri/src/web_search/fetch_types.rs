use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

#[derive(Serialize, Clone)]
pub struct FetchedPage {
    pub url: String,
    pub status: String,
    pub title: Option<String>,
    pub content: Option<String>,
    pub error_reason: Option<String>,
    #[serde(flatten)]
    pub evidence: PageEvidence,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct PageEvidence {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extraction_method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub final_url: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub data_links: Vec<DataLink>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct DataLink {
    pub url: String,
    pub label: String,
}

pub const USER_AGENT: &str =
    "Veyra/0.2 (+https://github.com/Vortextbloons/veyra; desktop research assistant)";
pub const MAX_BODY_BYTES: usize = 25_000_000;

/// One error shape for every web-fetch layer. The narrower names below are
/// aliases so call sites keep their domain wording while sharing the status,
/// retryability and Retry-After plumbing.
#[derive(Debug, Clone)]
pub(crate) struct FetchError {
    pub status: &'static str,
    pub reason: String,
    pub retryable: bool,
    pub retry_after: Option<Duration>,
}

impl FetchError {
    pub(crate) fn new(
        status: &'static str,
        reason: impl Into<String>,
        retryable: bool,
    ) -> Self {
        Self {
            status,
            reason: reason.into(),
            retryable,
            retry_after: None,
        }
    }

    /// I/O errors are only worth retrying when the failure was a network blip.
    pub(crate) fn io(status: &'static str, reason: impl Into<String>) -> Self {
        Self::new(status, reason, status == "network")
    }

    /// Prefix a lower-level failure without changing its status or retry policy.
    pub(crate) fn with_context(mut self, context: &str) -> Self {
        self.reason = format!("{context}: {}", self.reason);
        self
    }
}

pub(crate) type FetchIoError = FetchError;
pub(crate) type FetchFailure = FetchError;
pub(crate) type YoutubeError = FetchError;
pub(crate) type QwenError = FetchError;
pub const MIN_CONTENT_CHARS: usize = 200;

pub static FETCH_CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        // Do not auto-follow redirects: each target would need its own SSRF
        // validation, and reqwest's automatic policy cannot enforce that here.
        .redirect(reqwest::redirect::Policy::none())
        // Backstop for callers that only set a per-request timeout; individual
        // fetches still use the shared batch deadline where one is available.
        .timeout(Duration::from_secs(35))
        .build()
        .expect("failed to build fetch client")
});

pub const YOUTUBE_CACHE_TTL_SECS: i64 = 7 * 24 * 60 * 60;
pub const INNERTUBE_PLAYER_URL: &str =
    "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
pub const INNERTUBE_ANDROID_UA: &str = "com.google.android.youtube/20.10.38 (Linux; U; Android 14)";

#[derive(Deserialize)]
pub struct FetchRequest {
    pub url: String,
    pub timeout_secs: u64,
    pub max_chars: usize,
    pub cache_dir: PathBuf,
    #[serde(default = "default_bundle_enabled")]
    pub advanced_search_bundle_enabled: bool,
    /// Hard wall-clock budget for this page (shared across retries and fallbacks).
    #[serde(skip)]
    pub deadline: Option<Instant>,
    #[serde(default = "default_max_attempts")]
    pub max_attempts: u32,
}

fn default_bundle_enabled() -> bool {
    true
}

fn default_max_attempts() -> u32 {
    2
}
