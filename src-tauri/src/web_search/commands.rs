use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tokio::time::sleep;

use crate::connectivity::commands::ensure_network_access;
use crate::web_search::fetch_utils::byte_index_at_char_limit;

const MAX_SEARCH_RESULTS: usize = 10;
const DIRECT_SEARCH_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const ARXIV_MIN_INTERVAL: Duration = Duration::from_secs(3);
const WIKIPEDIA_MIN_INTERVAL: Duration = Duration::from_millis(900);
const DIRECT_SEARCH_MAX_RETRIES: u32 = 4;
/// A server-supplied Retry-After must not pin a Tauri task for minutes/hours.
const MAX_RETRY_DELAY: Duration = Duration::from_secs(1);
/// Wall-clock budget for a whole direct-source search, including retries.
const DIRECT_SEARCH_TOTAL_TIMEOUT: Duration = Duration::from_secs(30);
/// Keep a small slice of the budget for the next request instead of sleeping it away.
const MIN_REQUEST_BUDGET: Duration = Duration::from_millis(100);
const WIKIPEDIA_SNIPPET_CHARS: usize = 240;
const VEYRA_USER_AGENT: &str =
    "Veyra/0.2 (+https://github.com/Vortextbloons/veyra; desktop research assistant)";

struct ProviderRateState {
    last_arxiv: Option<Instant>,
    last_wikipedia: Option<Instant>,
}

type CacheKey = (String, usize);
type SearchCache<T> = parking_lot::Mutex<HashMap<CacheKey, (T, Instant)>>;

static DIRECT_SOURCE_RATE: LazyLock<Mutex<ProviderRateState>> = LazyLock::new(|| {
    Mutex::new(ProviderRateState {
        last_arxiv: None,
        last_wikipedia: None,
    })
});

static ARXIV_CACHE: LazyLock<SearchCache<ArxivSearchResponse>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static WIKIPEDIA_CACHE: LazyLock<SearchCache<WikipediaSearchResponse>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

async fn throttle_direct_source(provider: &str, min_interval: Duration) {
    let wait = {
        let mut state = DIRECT_SOURCE_RATE.lock();
        let slot = match provider {
            "arxiv" => &mut state.last_arxiv,
            _ => &mut state.last_wikipedia,
        };
        let now = Instant::now();
        let allowed_at = slot.unwrap_or(now);
        let start_at = if now >= allowed_at { now } else { allowed_at };
        let wait = start_at.saturating_duration_since(now);
        *slot = Some(start_at + min_interval);
        wait
    };
    if !wait.is_zero() {
        sleep(wait).await;
    }
}

fn normalize_direct_query(query: &str) -> String {
    let trimmed = query.trim();
    let end = byte_index_at_char_limit(trimmed, 240);
    if end == trimmed.len() {
        return trimmed.to_string();
    }
    trimmed[..end].trim().to_string()
}

fn cache_key(query: &str, limit: usize) -> (String, usize) {
    (query.to_lowercase(), limit)
}

fn read_cache<T: Clone>(map: &SearchCache<T>, key: &CacheKey) -> Option<T> {
    let guard = map.lock();
    guard.get(key).and_then(|(value, fetched_at)| {
        if fetched_at.elapsed() <= DIRECT_SEARCH_CACHE_TTL {
            Some(value.clone())
        } else {
            None
        }
    })
}

fn write_cache<T: Clone>(map: &SearchCache<T>, key: CacheKey, value: T) {
    let mut guard = map.lock();
    guard.retain(|_, (_, fetched_at)| fetched_at.elapsed() <= DIRECT_SEARCH_CACHE_TTL);
    if guard.len() > 128 {
        guard.clear();
    }
    guard.insert(key, (value, Instant::now()));
}

fn retry_delay(attempt: u32, retry_after: Option<Duration>) -> Duration {
    retry_after
        .unwrap_or_else(|| Duration::from_millis(250u64 << attempt.min(3)))
        .min(MAX_RETRY_DELAY)
}

/// Clamp a backoff so it cannot consume the budget reserved for the next try.
fn bounded_delay(delay: Duration, deadline: Instant) -> Duration {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining < MIN_REQUEST_BUDGET {
        Duration::ZERO
    } else {
        delay.min(remaining - MIN_REQUEST_BUDGET)
    }
}

async fn get_with_retry(
    client: &reqwest::Client,
    url: &str,
    label: &str,
    deadline: Instant,
) -> Result<reqwest::Response, String> {
    let mut attempt = 0u32;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining < MIN_REQUEST_BUDGET {
            return Err(format!("{label} request timed out"));
        }
        match tokio::time::timeout(remaining, client.get(url).send()).await {
            Ok(Ok(response)) => {
                let status = response.status();
                if status.is_success() {
                    return Ok(response);
                }
                let retryable =
                    status.as_u16() == 429 || status.as_u16() == 408 || status.is_server_error();
                if !retryable || attempt >= DIRECT_SEARCH_MAX_RETRIES {
                    return Err(format!("{label} returned HTTP {}", status.as_u16()));
                }
                let retry_after = response
                    .headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok())
                    .map(Duration::from_secs);
                attempt += 1;
                sleep(bounded_delay(
                    retry_delay(attempt - 1, retry_after),
                    deadline,
                ))
                .await;
            }
            Ok(Err(err)) => {
                if attempt >= DIRECT_SEARCH_MAX_RETRIES {
                    return Err(format!("{label} request failed: {err}"));
                }
                attempt += 1;
                sleep(bounded_delay(retry_delay(attempt - 1, None), deadline)).await;
            }
            Err(_) => return Err(format!("{label} request timed out")),
        }
    }
}

static ARXIV_CLIENT: LazyLock<Result<reqwest::Client, String>> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(VEYRA_USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to build arxiv HTTP client: {e}"))
});

static WIKIPEDIA_CLIENT: LazyLock<Result<reqwest::Client, String>> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(VEYRA_USER_AGENT)
        .build()
        .map_err(|e| format!("Failed to build wikipedia HTTP client: {e}"))
});

#[derive(Serialize, Deserialize, Clone)]
pub struct TauriSearchResult {
    pub id: String,
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub engine: String,
    pub score: f64,
    pub published_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TauriSearchResponse {
    pub query: String,
    pub results: Vec<TauriSearchResult>,
    pub result_count: usize,
    pub engine: String,
    pub degraded: bool,
}

pub(crate) fn simple_hash(s: &str) -> u64 {
    let mut hasher = std::hash::DefaultHasher::new();
    s.hash(&mut hasher);
    hasher.finish()
}

// ── ArXiv Search ──────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct ArxivResult {
    pub id: String,
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub authors: String,
    pub published: String,
    pub updated: String,
    pub summary: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ArxivSearchResponse {
    pub query: String,
    pub results: Vec<ArxivResult>,
    pub result_count: usize,
}

fn parse_arxiv_xml_entry(entry_xml: &str) -> Option<ArxivResult> {
    let doc = quick_xml::Reader::from_str(entry_xml);
    let mut buf = Vec::new();
    let mut reader = doc;

    let mut id = String::new();
    let mut title = String::new();
    let mut summary = String::new();
    let mut authors: Vec<String> = Vec::new();
    let mut published = String::new();
    let mut updated = String::new();
    let mut in_tag: Option<String> = None;
    let mut in_author = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(quick_xml::events::Event::Start(ref e))
            | Ok(quick_xml::events::Event::Empty(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                match tag.as_str() {
                    "id" => in_tag = Some("id".into()),
                    "title" => in_tag = Some("title".into()),
                    "summary" => in_tag = Some("summary".into()),
                    "published" => in_tag = Some("published".into()),
                    "updated" => in_tag = Some("updated".into()),
                    "author" => in_author = true,
                    "name" if in_author => in_tag = Some("name".into()),
                    _ => {}
                }
            }
            Ok(quick_xml::events::Event::End(ref e)) => {
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if tag == "author" {
                    in_author = false;
                }
                in_tag = None;
            }
            Ok(quick_xml::events::Event::Text(ref e)) => {
                if let Some(ref tag) = in_tag {
                    let text = e.decode().unwrap_or_default().to_string();
                    match tag.as_str() {
                        "id" => id = text,
                        "title" => title = text,
                        "summary" => summary = text,
                        "published" => published = text,
                        "updated" => updated = text,
                        "name" if in_author => authors.push(text),
                        _ => {}
                    }
                }
            }
            Ok(quick_xml::events::Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    if id.is_empty() || title.is_empty() {
        return None;
    }

    // Clean up title (ArXiv titles often have newlines)
    let title = title.replace('\n', " ").trim().to_string();
    let summary = summary.replace('\n', " ").trim().to_string();
    let authors_str = authors.join(", ");

    // Build abstract snippet (first 300 characters, never mid-codepoint).
    let cut = byte_index_at_char_limit(&summary, 300);
    let snippet = if cut < summary.len() {
        format!("{}…", &summary[..cut])
    } else {
        summary.clone()
    };

    Some(ArxivResult {
        id: id.clone(),
        title,
        url: id,
        snippet,
        authors: authors_str,
        published,
        updated,
        summary,
    })
}

#[tauri::command]
pub async fn search_arxiv(query: String, limit: usize) -> Result<ArxivSearchResponse, String> {
    ensure_network_access()?;
    let normalized_query = normalize_direct_query(&query);
    let effective_limit = limit.clamp(1, MAX_SEARCH_RESULTS);
    let key = cache_key(&normalized_query, effective_limit);

    if let Some(cached) = read_cache(&ARXIV_CACHE, &key) {
        return Ok(cached);
    }

    let deadline = Instant::now() + DIRECT_SEARCH_TOTAL_TIMEOUT;
    throttle_direct_source("arxiv", ARXIV_MIN_INTERVAL).await;

    let api_url = format!(
        "https://export.arxiv.org/api/query?search_query=all:{}&start=0&max_results={}&sortBy=relevance",
        urlencoding::encode(&normalized_query),
        effective_limit
    );

    let client = ARXIV_CLIENT.as_ref().map_err(Clone::clone)?;
    let response = get_with_retry(client, &api_url, "ArXiv API", deadline).await?;

    let remaining = deadline.saturating_duration_since(Instant::now());
    let xml_body = tokio::time::timeout(remaining, response.text())
        .await
        .map_err(|_| "ArXiv API request timed out".to_string())?
        .map_err(|e| format!("ArXiv API body read failed: {e}"))?;

    // These are at most ten tiny Atom entries; a sequential pass avoids paying
    // for a thread pool on every search.
    let mut entry_slices: Vec<String> = Vec::new();
    let mut remaining = xml_body.as_str();

    while let Some(entry_start) = remaining.find("<entry>") {
        let entry_end = remaining[entry_start..]
            .find("</entry>")
            .map(|e| entry_start + e + 8);
        if let Some(end) = entry_end {
            entry_slices.push(remaining[entry_start..end].to_string());
            remaining = &remaining[end..];
        } else {
            break;
        }
    }

    let results: Vec<ArxivResult> = entry_slices
        .iter()
        .filter_map(|entry| parse_arxiv_xml_entry(entry))
        .collect();

    let result_count = results.len();
    let payload = ArxivSearchResponse {
        query: normalized_query,
        results,
        result_count,
    };
    write_cache(&ARXIV_CACHE, key, payload.clone());
    Ok(payload)
}

// ── Wikipedia Search ──────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct WikipediaResult {
    pub id: String,
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub extract: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct WikipediaSearchResponse {
    pub query: String,
    pub results: Vec<WikipediaResult>,
    pub result_count: usize,
}

/// MediaWiki can produce the ranked search results and their intro extracts in
/// a single request via `generator=search`. `index` preserves search ranking.
fn parse_wikipedia_pages(
    body: &serde_json::Value,
    limit: usize,
) -> Result<Vec<WikipediaResult>, String> {
    let pages = body
        .get("query")
        .and_then(|query| query.get("pages"))
        .and_then(|pages| pages.as_object())
        .ok_or_else(|| "Wikipedia search API returned unexpected format".to_string())?;

    let mut ranked: Vec<(u64, &serde_json::Value)> = pages
        .values()
        .filter_map(|page| {
            page.get("pageid")?.as_u64()?;
            let rank = page
                .get("index")
                .and_then(serde_json::Value::as_u64)
                .unwrap_or(u64::MAX);
            Some((rank, page))
        })
        .collect();
    ranked.sort_by_key(|(rank, _)| *rank);

    let mut results = Vec::new();
    for (_, page) in ranked.into_iter().take(limit) {
        let Some(title) = page.get("title").and_then(|title| title.as_str()) else {
            continue;
        };
        if title.is_empty() {
            continue;
        }
        let extract = page
            .get("extract")
            .and_then(|extract| extract.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        // The old two-step flow used the highlighted HTML search snippet.
        // This combined query returns a plain-text intro, so derive a short
        // preview from it instead (no markup to strip).
        let cut = byte_index_at_char_limit(&extract, WIKIPEDIA_SNIPPET_CHARS);
        let snippet = if cut < extract.len() {
            format!("{}…", &extract[..cut])
        } else {
            extract.clone()
        };
        let url = format!(
            "https://en.wikipedia.org/wiki/{}",
            urlencoding::encode(&title.replace(' ', "_"))
        );
        results.push(WikipediaResult {
            id: format!("{:x}", simple_hash(&url)),
            title: title.to_string(),
            url,
            snippet,
            extract,
        });
    }
    Ok(results)
}

#[tauri::command]
pub async fn search_wikipedia(
    query: String,
    limit: usize,
) -> Result<WikipediaSearchResponse, String> {
    ensure_network_access()?;
    let normalized_query = normalize_direct_query(&query);
    let effective_limit = limit.clamp(1, MAX_SEARCH_RESULTS);
    let key = cache_key(&normalized_query, effective_limit);

    if let Some(cached) = read_cache(&WIKIPEDIA_CACHE, &key) {
        return Ok(cached);
    }

    let deadline = Instant::now() + DIRECT_SEARCH_TOTAL_TIMEOUT;
    throttle_direct_source("wikipedia", WIKIPEDIA_MIN_INTERVAL).await;

    let api_url = format!(
        "https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch={}&gsrlimit={}&prop=extracts&exintro=true&explaintext=true&format=json&origin=*",
        urlencoding::encode(&normalized_query),
        effective_limit
    );

    let client = WIKIPEDIA_CLIENT.as_ref().map_err(Clone::clone)?;
    let response = get_with_retry(client, &api_url, "Wikipedia API", deadline).await?;

    let remaining = deadline.saturating_duration_since(Instant::now());
    let body: serde_json::Value = tokio::time::timeout(remaining, response.json())
        .await
        .map_err(|_| "Wikipedia API request timed out".to_string())?
        .map_err(|e| format!("Wikipedia API JSON parse failed: {e}"))?;

    let results = parse_wikipedia_pages(&body, effective_limit)?;
    let result_count = results.len();
    let payload = WikipediaSearchResponse {
        query: normalized_query,
        results,
        result_count,
    };
    write_cache(&WIKIPEDIA_CACHE, key, payload.clone());
    Ok(payload)
}

// ── Guarded fetch command ──────────────────────────────────────────────────

/// Registered in place of `fetch_commands::fetch_and_extract_pages` so the
/// Offline kill-switch also covers the direct page-fetch path.
#[tauri::command(rename = "fetch_and_extract_pages")]
#[allow(clippy::too_many_arguments)]
pub async fn guarded_fetch_and_extract_pages(
    app: tauri::AppHandle,
    urls: Vec<String>,
    concurrency: usize,
    timeout_secs: u64,
    max_chars_per_source: usize,
    cache_dir: PathBuf,
    bypass_cache: Option<bool>,
    advanced_search_bundle_enabled: Option<bool>,
    batch_grace_secs: Option<u64>,
    max_attempts: Option<u32>,
) -> Result<Vec<crate::web_search::fetch_types::FetchedPage>, String> {
    ensure_network_access()?;
    super::fetch_commands::fetch_and_extract_pages(
        app,
        urls,
        concurrency,
        timeout_secs,
        max_chars_per_source,
        cache_dir,
        bypass_cache,
        advanced_search_bundle_enabled,
        batch_grace_secs,
        max_attempts,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_delay_clamps_server_and_backoff_delays() {
        assert_eq!(
            retry_delay(0, Some(Duration::from_secs(3600))),
            MAX_RETRY_DELAY
        );
        assert_eq!(
            retry_delay(2, Some(Duration::from_secs(u64::MAX))),
            MAX_RETRY_DELAY
        );
        assert!(retry_delay(0, None) < MAX_RETRY_DELAY);
        assert_eq!(retry_delay(9, None), MAX_RETRY_DELAY);
    }

    #[test]
    fn bounded_delay_never_eats_the_final_request_budget() {
        let deadline = Instant::now() + Duration::from_millis(120);
        let delay = bounded_delay(Duration::from_secs(3600), deadline);
        assert!(delay <= Duration::from_millis(20));
    }

    #[test]
    fn direct_query_truncates_on_a_unicode_char_boundary() {
        let query = "é".repeat(300);
        let normalized = normalize_direct_query(&query);
        assert_eq!(normalized.chars().count(), 240);
        assert!(normalized.chars().all(|c| c == 'é'));
    }

    #[test]
    fn arxiv_snippet_truncates_on_a_unicode_char_boundary() {
        let summary = "é".repeat(320);
        let xml = format!(
            "<entry><id>https://arxiv.org/abs/1</id><title>Café</title><summary>{summary}</summary></entry>"
        );
        let result = parse_arxiv_xml_entry(&xml).expect("entry");
        assert_eq!(result.snippet.chars().count(), 301);
        assert!(result.snippet.ends_with('…'));
    }

    #[test]
    fn wikipedia_pages_keep_search_rank_and_unicode_snippets() {
        let body = serde_json::json!({
            "query": {
                "pages": {
                    "2": { "pageid": 2, "index": 2, "title": "Second", "extract": "short" },
                    "1": { "pageid": 1, "index": 1, "title": "Café", "extract": "é".repeat(250) }
                }
            }
        });
        let results = parse_wikipedia_pages(&body, 10).expect("pages");
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].title, "Café");
        assert_eq!(results[0].snippet.chars().count(), 241);
        assert!(results[0].snippet.ends_with('…'));
        assert_eq!(results[1].title, "Second");
        assert_eq!(results[1].snippet, "short");
    }
}
