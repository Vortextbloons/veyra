use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::Manager;
use tokio::sync::Semaphore;
use tokio::time::sleep;

use crate::connectivity::commands::ensure_network_access;
use crate::web_search::fetch_cache;
use crate::web_search::fetch_data::DataFormat;
use crate::web_search::fetch_documents::{
    fetch_office_document, handle_document, is_epub_url, is_office_url, OfficeKind,
};
use crate::web_search::fetch_html::extract_html_evidence;
use crate::web_search::fetch_qwen::handle_qwen_ai_blog;
use crate::web_search::fetch_security::{
    client_for_target, resolve_validated_target, ssrf_check_with_deadline,
};
use crate::web_search::fetch_types::{
    FetchFailure, FetchRequest, FetchedPage, PageEvidence, MAX_BODY_BYTES,
};
use crate::web_search::fetch_utils::{
    backoff, decode_utf8_lossy, detect_document_kind, is_cancelled, is_epub_content_type,
    is_low_quality_extracted_text, is_office_content_type, make_error_page, read_body_capped,
    retry_after, run_blocking_extraction, transient_error_page, truncate_at_sentence_boundary,
    DocumentKind, MAX_RETRY_DELAY,
};
use crate::web_search::fetch_youtube::handle_youtube;

const FETCH_MAX_ATTEMPTS: u32 = 2;
const FETCH_MAX_REDIRECTS: usize = 5;
/// Extra wall-clock allowance on top of the per-page timeout before the whole
/// batch gives up on a page (covers redirect hops).
const FETCH_BUDGET_GRACE_SECS: u64 = 4;

fn validate_cache_dir(cache_dir: &std::path::Path, app: &tauri::AppHandle) -> Result<(), String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?;
    if cache_dir == app_data.join("web_fetch_cache") {
        std::fs::create_dir_all(&app_data)
            .map_err(|e| format!("failed to create app data directory: {e}"))?;
        match std::fs::create_dir(cache_dir) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(format!("failed to create web fetch cache: {error}")),
        }
    }
    let app_data_canonical = std::fs::canonicalize(&app_data)
        .map_err(|e| format!("failed to canonicalize app data dir: {e}"))?;
    let cache_canonical = std::fs::canonicalize(cache_dir)
        .map_err(|e| format!("cache directory does not exist: {e}"))?;
    if !cache_canonical.starts_with(&app_data_canonical) || !cache_canonical.is_dir() {
        return Err("cache directory must be inside the app data directory".into());
    }
    Ok(())
}

/// Shared guard for the optional extraction bundle. `capability` is the
/// user-facing feature name used in the error message.
fn bundle_required(
    capability: &str,
    url: &str,
    max_chars: usize,
    cache_dir: &std::path::Path,
    enabled: bool,
) -> Option<FetchedPage> {
    if enabled {
        return None;
    }
    Some(make_error_page(
        url,
        max_chars,
        "extraction",
        &format!("Advanced Search Bundle is disabled ({capability} unavailable)"),
        cache_dir,
    ))
}

fn remaining_budget(deadline: Option<Instant>) -> Option<Duration> {
    deadline.map(|deadline| deadline.saturating_duration_since(Instant::now()))
}

fn timeout_failure() -> FetchFailure {
    FetchFailure::new("timeout", "Fetch time budget exhausted", false)
}

/// Resolve a `Location` header against the URL that produced it.
fn resolve_redirect_target(current: &url::Url, location: &str) -> Result<url::Url, FetchFailure> {
    let next = current.join(location).map_err(|error| {
        FetchFailure::new("http", format!("Invalid redirect target: {error}"), false)
    })?;
    if !matches!(next.scheme(), "http" | "https") {
        return Err(FetchFailure::new(
            "ssrf_blocked",
            format!("Redirect to unsupported scheme: {}", next.scheme()),
            false,
        ));
    }
    Ok(next)
}

/// GET a URL, following redirects manually so every hop is SSRF-checked and
/// DNS-pinned, and reading the body with a cap enforced while streaming.
/// Returns the final body, the URL it was served from, and its content type.
async fn fetch_following_redirects(
    start: &url::Url,
    timeout: Duration,
    deadline: Option<Instant>,
) -> Result<(Vec<u8>, url::Url, String), FetchFailure> {
    let mut current = start.clone();

    for _ in 0..=FETCH_MAX_REDIRECTS {
        let effective = match remaining_budget(deadline) {
            Some(remaining) => {
                if remaining < Duration::from_millis(150) {
                    return Err(timeout_failure());
                }
                remaining.min(timeout)
            }
            None => timeout,
        };

        // Resolve and validate before connecting, then pin the connection to
        // the validated IP so a second DNS answer cannot rebind the host.
        let target = resolve_validated_target(&current, deadline).await?;
        let client = client_for_target(&current, &target);

        let mut response = match tokio::time::timeout(
            effective,
            client
                .get(current.clone())
                .header(reqwest::header::ACCEPT_ENCODING, "identity")
                .timeout(effective)
                .send(),
        )
        .await
        {
            Ok(Ok(response)) => response,
            Ok(Err(error)) => {
                let (status, reason) = if error.is_timeout() {
                    ("timeout", "Request timed out".to_string())
                } else {
                    ("network", format!("Network error: {error}"))
                };
                return Err(FetchFailure::new(status, reason, status == "network"));
            }
            Err(_) => {
                return Err(FetchFailure::new(
                    "timeout",
                    format!("Request timed out after {}s", effective.as_secs().max(1)),
                    false,
                ))
            }
        };

        let status = response.status();
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_lowercase();

        if status.is_success() {
            let body = read_body_capped(&mut response, MAX_BODY_BYTES, deadline).await?;
            return Ok((body, current, content_type));
        }

        if status.is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let Some(location) = location else {
                return Err(FetchFailure::new(
                    "http",
                    format!("HTTP {} without a Location header", status.as_u16()),
                    false,
                ));
            };
            let next = resolve_redirect_target(&current, location)?;
            current = next;
            continue;
        }

        let retryable =
            status.as_u16() == 429 || status.as_u16() == 408 || status.is_server_error();
        let mut failure = FetchFailure::new("http", format!("HTTP {}", status.as_u16()), retryable);
        failure.retry_after = retry_after(&response);
        return Err(failure);
    }

    Err(FetchFailure::new(
        "http",
        format!("Too many redirects (more than {FETCH_MAX_REDIRECTS})"),
        false,
    ))
}

async fn fetch_one(req: FetchRequest) -> FetchedPage {
    let url = req.url.clone();
    let max_chars = req.max_chars;
    let deadline = req.deadline;

    if is_cancelled(deadline) {
        return transient_error_page(&url, "timeout", "Fetch time budget exhausted");
    }

    let parsed = match url::Url::parse(&url) {
        Ok(p) => p,
        Err(e) => {
            return make_error_page(
                &url,
                max_chars,
                "invalid_url",
                &format!("Invalid URL: {e}"),
                &req.cache_dir,
            )
        }
    };

    let youtube_url = crate::web_search::fetch_youtube::is_youtube_url(&parsed);
    let qwen_blog_url = crate::web_search::fetch_qwen::is_qwen_ai_blog_url(&parsed);

    if let Some(cached) = fetch_cache::read(&url, max_chars, &req.cache_dir) {
        let requires_bundle = matches!(
            cached.evidence.source_type.as_deref(),
            Some("pdf" | "docx" | "xlsx" | "pptx" | "epub" | "youtube")
        ) || cached.evidence.extraction_method.as_deref() == Some("qwen_api");
        if cached.status == "ok" && (!requires_bundle || req.advanced_search_bundle_enabled) {
            return cached.into_page();
        }
        if !youtube_url
            && !qwen_blog_url
            && cached
                .error_reason
                .as_ref()
                .is_some_and(|reason| !reason.starts_with("Advanced Search Bundle is disabled"))
        {
            return cached.into_page();
        }
    }

    if youtube_url || (qwen_blog_url && req.advanced_search_bundle_enabled) {
        if let Err(error) = ssrf_check_with_deadline(&parsed, deadline).await {
            return make_error_page(&url, max_chars, error.status, &error.reason, &req.cache_dir);
        }
    }
    if youtube_url {
        if !req.advanced_search_bundle_enabled {
            return make_error_page(
                &url,
                max_chars,
                "extraction",
                "Advanced Search Bundle is disabled (YouTube transcripts unavailable)",
                &req.cache_dir,
            );
        }
        return handle_youtube(&req).await;
    }

    // The vendor-specific Qwen path is part of the advanced bundle; with the
    // bundle off, fall through to generic HTML extraction instead of calling
    // undocumented endpoints.
    if qwen_blog_url && req.advanced_search_bundle_enabled {
        return handle_qwen_ai_blog(&req, &parsed).await;
    }

    let timeout = Duration::from_secs(req.timeout_secs.clamp(2, 30));

    let mut attempt = 0u32;
    let fetched = loop {
        if is_cancelled(deadline) {
            break Err(timeout_failure());
        }
        let attempt_timeout = match remaining_budget(deadline) {
            Some(remaining) => {
                if remaining < Duration::from_millis(200) {
                    break Err(timeout_failure());
                }
                remaining.min(timeout)
            }
            None => timeout,
        };

        match fetch_following_redirects(&parsed, attempt_timeout, deadline).await {
            Ok(response) => break Ok(response),
            Err(failure) => {
                let budget_left = remaining_budget(req.deadline)
                    .map(|remaining| remaining > Duration::from_secs(1))
                    .unwrap_or(true);
                if failure.retryable && attempt + 1 < req.max_attempts && budget_left {
                    let delay = failure
                        .retry_after
                        .unwrap_or_else(|| backoff(attempt))
                        .min(MAX_RETRY_DELAY);
                    attempt += 1;
                    sleep(delay).await;
                    continue;
                }
                break Err(failure);
            }
        }
    };

    let (body_bytes, final_url, content_type) = match fetched {
        Ok(fetched) => fetched,
        Err(failure) => {
            return make_error_page(
                &url,
                max_chars,
                failure.status,
                &failure.reason,
                &req.cache_dir,
            );
        }
    };

    let data_format = DataFormat::detect(&content_type, &final_url);
    let served_url = final_url.as_str();
    let html_response =
        content_type.contains("text/html") || content_type.contains("application/xhtml");
    let office = is_office_content_type(&content_type)
        || (!html_response && (is_office_url(served_url) || is_office_url(&url)));
    let epub = is_epub_content_type(&content_type)
        || (!html_response && (is_epub_url(served_url) || is_epub_url(&url)));
    let hint = if content_type.contains("application/pdf") {
        DocumentKind::Pdf
    } else if office {
        DocumentKind::Office
    } else if epub {
        DocumentKind::Epub
    } else {
        DocumentKind::Auto
    };

    // One blocking job does signature detection, extraction, truncation and
    // cache writes. The body is moved in rather than cloned for each branch,
    // and the OLE/ZIP scan no longer runs on an async worker.
    let bundle_enabled = req.advanced_search_bundle_enabled;
    run_blocking_extraction(&url, {
        let url = url.clone();
        let cache_dir = req.cache_dir.clone();
        move || {
            let mut page = if let Some(format) = data_format {
                match format.preview(&body_bytes, max_chars) {
                    Ok((content, truncated)) => FetchedPage {
                        url: url.clone(),
                        status: "ok".into(),
                        title: None,
                        content: Some(content),
                        error_reason: None,
                        evidence: PageEvidence {
                            source_type: Some(format.label().into()),
                            extraction_method: Some("data_export".into()),
                            truncated,
                            ..Default::default()
                        },
                    },
                    Err(reason) => make_error_page(&url, max_chars, "extraction", reason, &cache_dir),
                }
            } else { match detect_document_kind(&body_bytes, hint) {
                DocumentKind::Pdf => {
                    if let Some(page) = bundle_required(
                        "PDF extraction",
                        &url,
                        max_chars,
                        &cache_dir,
                        bundle_enabled,
                    ) {
                        return page;
                    }
                    handle_document(OfficeKind::Pdf, &url, &body_bytes, max_chars, &cache_dir)
                }
                DocumentKind::Office => {
                    if let Some(page) = bundle_required(
                        "Office document extraction",
                        &url,
                        max_chars,
                        &cache_dir,
                        bundle_enabled,
                    ) {
                        return page;
                    }
                    fetch_office_document(&url, final_url.as_str(), &content_type, &body_bytes, max_chars, &cache_dir)
                }
                DocumentKind::Epub => {
                    if let Some(page) = bundle_required(
                        "EPUB extraction",
                        &url,
                        max_chars,
                        &cache_dir,
                        bundle_enabled,
                    ) {
                        return page;
                    }
                    handle_document(OfficeKind::Epub, &url, &body_bytes, max_chars, &cache_dir)
                }
                DocumentKind::Html => {
                    if is_cancelled(deadline) {
                        return transient_error_page(&url, "timeout", "Fetch time budget exhausted");
                    }
                    if !content_type.is_empty() && !content_type.starts_with("text/") && !html_response {
                        return make_error_page(
                            &url, max_chars, "unsupported",
                            &format!("Unsupported content-type: {content_type}"), &cache_dir,
                        );
                    }
                    let body = decode_utf8_lossy(body_bytes);
                    match extract_html_evidence(&body, &final_url, deadline) {
                        Ok((content, title, data_links)) => {
                            if is_cancelled(deadline) {
                                return transient_error_page(
                                    &url,
                                    "timeout",
                                    "Fetch time budget exhausted",
                                );
                            }
                            let content_trimmed = content.trim();
                            if is_low_quality_extracted_text(content_trimmed) {
                                return make_error_page(
                                    &url,
                                    max_chars,
                                    "extraction",
                                    "Extraction returned binary or garbled content (likely a mislabeled document download)",
                                    &cache_dir,
                                );
                            }
                            let content = truncate_at_sentence_boundary(content_trimmed, max_chars);
                            let truncated = content.len() < content_trimmed.len();
                            FetchedPage {
                                url: url.clone(),
                                status: "ok".into(),
                                title,
                                content: Some(content),
                                error_reason: None,
                                evidence: PageEvidence {
                                    source_type: Some("webpage".into()),
                                    extraction_method: Some("readability".into()),
                                    data_links,
                                    truncated,
                                    ..Default::default()
                                },
                            }
                        }
                        Err("cancelled") => {
                            transient_error_page(&url, "timeout", "Fetch time budget exhausted")
                        }
                        Err(reason) => {
                            make_error_page(&url, max_chars, "extraction", reason, &cache_dir)
                        }
                    }
                }
                DocumentKind::Auto => unreachable!("detect_document_kind resolves Auto"),
            }};
            if final_url.as_str() != url {
                page.evidence.final_url = Some(final_url.into());
            }
            if page.status == "ok" {
                fetch_cache::store_success(&page, max_chars, 24 * 60 * 60, &cache_dir);
            }
            page
        }
    })
    .await
}

#[tauri::command]
pub async fn fetch_and_extract_pages(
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
    first_readable_page: Option<bool>,
    evidence_query: Option<String>,
    batch_budget_ms: Option<u64>,
) -> Result<Vec<FetchedPage>, String> {
    ensure_network_access()?;
    let cache_dir = if bypass_cache.unwrap_or(false) {
        PathBuf::new()
    } else {
        if cache_dir.as_os_str().is_empty() {
            return Err("Cache directory is required".into());
        }
        validate_cache_dir(&cache_dir, &app)?;
        cache_dir
    };
    let sem_concurrency = concurrency.clamp(1, 16);
    let semaphore = std::sync::Arc::new(Semaphore::new(sem_concurrency));
    let max_chars = max_chars_per_source.clamp(500, 50_000);
    let timeout = timeout_secs.clamp(2, 30);
    let bundle_enabled = advanced_search_bundle_enabled.unwrap_or(true);
    let grace_secs = batch_grace_secs
        .unwrap_or(FETCH_BUDGET_GRACE_SECS)
        .min(FETCH_BUDGET_GRACE_SECS);
    let effective_max_attempts = max_attempts
        .unwrap_or(FETCH_MAX_ATTEMPTS)
        .clamp(1, FETCH_MAX_ATTEMPTS);
    // One shared wall-clock budget keeps a single dead host from stalling the
    // whole batch: retries and redirect hops share it.
    let batch_budget = Duration::from_secs(timeout + grace_secs);
    let deadline = Instant::now()
        + batch_budget_ms.map_or(batch_budget, |ms| {
            batch_budget.min(Duration::from_millis(ms))
        });
    let evidence_terms = evidence_query
        .as_deref()
        .map(search_terms)
        .unwrap_or_default();

    let mut tasks = tokio::task::JoinSet::new();
    let mut pending = std::collections::HashMap::with_capacity(urls.len());
    for (index, url) in urls.into_iter().enumerate() {
        let permit_source = semaphore.clone();
        let cache_dir = cache_dir.clone();
        let url_for_error = url.clone();
        let handle = tasks.spawn(async move {
            // An expired deadline must fail immediately; queued tasks must not
            // acquire a permit or get a fresh allowance to run anyway.
            let budget = deadline.saturating_duration_since(Instant::now());
            if budget.is_zero() {
                return Some(transient_error_page(
                    &url,
                    "timeout",
                    "Fetch budget exhausted",
                ));
            }
            let _permit = permit_source.acquire_owned().await.ok()?;
            let budget = deadline.saturating_duration_since(Instant::now());
            if budget.is_zero() {
                return Some(transient_error_page(
                    &url,
                    "timeout",
                    "Fetch budget exhausted",
                ));
            }
            let req = FetchRequest {
                url: url.clone(),
                timeout_secs: timeout,
                max_chars,
                cache_dir,
                advanced_search_bundle_enabled: bundle_enabled,
                deadline: Some(deadline),
                max_attempts: effective_max_attempts,
            };
            // Hard stop for the page, including extraction work that the
            // network deadline does not cover. No floor: a shared budget that
            // is already gone returns at once.
            match tokio::time::timeout(budget, fetch_one(req)).await {
                Ok(page) => Some(page),
                Err(_) => Some(transient_error_page(
                    &url,
                    "timeout",
                    "Fetch budget exhausted",
                )),
            }
        });
        pending.insert(handle.id(), (index, url_for_error));
    }
    collect_fetched_pages(
        tasks,
        pending,
        first_readable_page.unwrap_or(false),
        &evidence_terms,
        max_chars,
        &cache_dir,
    )
    .await
}

fn search_terms(query: &str) -> Vec<String> {
    let mut terms: Vec<_> = query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|term| term.chars().count() >= 2)
        .map(str::to_lowercase)
        .filter(|term| {
            !matches!(
                term.as_str(),
                "what"
                    | "who"
                    | "where"
                    | "how"
                    | "is"
                    | "are"
                    | "the"
                    | "a"
                    | "an"
                    | "to"
                    | "for"
                    | "of"
                    | "in"
                    | "on"
                    | "with"
                    | "do"
                    | "does"
                    | "can"
                    | "i"
            )
        })
        .take(16)
        .collect();
    terms.sort_unstable();
    terms.dedup();
    terms
}

fn has_matching_passage(content: &str, terms: &[String]) -> bool {
    // A short query or matches scattered over a whole page provide weak evidence.
    terms.len() >= 2
        && content.split("\n\n").any(|passage| {
            if !(60..=1_500).contains(&passage.len()) {
                return false;
            }
            let lower = passage.to_lowercase();
            let words: std::collections::HashSet<_> =
                lower.split(|c: char| !c.is_alphanumeric()).collect();
            terms.iter().all(|term| words.contains(term.as_str()))
        })
}

async fn collect_fetched_pages(
    mut tasks: tokio::task::JoinSet<Option<FetchedPage>>,
    mut pending: std::collections::HashMap<tokio::task::Id, (usize, String)>,
    first_readable_page: bool,
    evidence_terms: &[String],
    max_chars: usize,
    cache_dir: &Path,
) -> Result<Vec<FetchedPage>, String> {
    let mut results = Vec::with_capacity(tasks.len());
    while let Some(result) = tasks.join_next_with_id().await {
        match result {
            Ok((id, Some(page))) => {
                let (index, _) = pending.remove(&id).expect("fetch task was registered");
                let enough_evidence = page.status == "ok"
                    && page.content.as_deref().is_some_and(|text| {
                        (first_readable_page && !text.trim().is_empty())
                            || has_matching_passage(text, evidence_terms)
                    });
                results.push((index, page));
                if enough_evidence {
                    // Dropping the JoinSet cancels the remaining page requests.
                    break;
                }
            }
            Ok((id, None)) => {
                pending.remove(&id);
            }
            Err(e) if e.is_panic() => {
                let (index, url) = pending.remove(&e.id()).expect("fetch task was registered");
                eprintln!("[web_fetch] fetch panicked for {url}: {e}");
                results.push((
                    index,
                    make_error_page(
                        &url,
                        max_chars,
                        "extraction",
                        "Page extraction failed unexpectedly",
                        cache_dir,
                    ),
                ));
            }
            Err(e) => {
                return Err(format!("Fetch task failed: {e}"));
            }
        }
    }
    results.sort_unstable_by_key(|(index, _)| *index);
    Ok(results.into_iter().map(|(_, page)| page).collect())
}

#[tauri::command]
pub fn clear_web_fetch_cache(app: tauri::AppHandle, cache_dir: PathBuf) -> Result<(), String> {
    validate_cache_dir(&cache_dir, &app)?;
    fetch_cache::clear(&cache_dir)
}

#[tauri::command]
pub fn get_web_fetch_cache_stats(
    app: tauri::AppHandle,
    cache_dir: PathBuf,
) -> Result<fetch_cache::CacheStats, String> {
    validate_cache_dir(&cache_dir, &app)?;
    Ok(fetch_cache::stats(&cache_dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "uses the live World Bank Indicators API"]
    async fn reads_live_publisher_data_export() {
        let url = "https://api.worldbank.org/v2/country/usa/indicator/SP.URB.TOTL?format=json&date=2019:2024";
        let page = fetch_one(FetchRequest {
            url: url.into(),
            timeout_secs: 8,
            max_chars: 12_000,
            cache_dir: PathBuf::new(),
            advanced_search_bundle_enabled: false,
            deadline: Some(Instant::now() + Duration::from_secs(8)),
            max_attempts: 2,
        })
        .await;
        assert_eq!(page.status, "ok", "{:?}", page.error_reason);
        assert_eq!(page.evidence.source_type.as_deref(), Some("json"));
        assert!(!page.evidence.truncated);
        let content = page.content.unwrap();
        assert!(content.contains("Urban population"));
        assert!(content.contains("\"date\":\"2024\""));
    }

    #[tokio::test]
    async fn first_readable_page_releases_a_slower_higher_ranked_fetch() {
        let slow = "https://example.com/slow";
        let fast = "https://example.com/fast";
        let mut tasks = tokio::task::JoinSet::new();
        let slow_task = tasks.spawn(std::future::pending());
        let fast_task = tasks.spawn(async move {
            Some(FetchedPage {
                url: fast.to_string(),
                status: "ok".to_string(),
                title: None,
                content: Some("Readable evidence".to_string()),
                error_reason: None,
                evidence: Default::default(),
            })
        });
        let pending = [
            (slow_task.id(), (0, slow.to_string())),
            (fast_task.id(), (1, fast.to_string())),
        ]
        .into_iter()
        .collect();
        let pages = tokio::time::timeout(
            Duration::from_secs(1),
            collect_fetched_pages(tasks, pending, true, &[], 1_000, Path::new("")),
        )
        .await
        .expect("the first page should release the batch")
        .unwrap();
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].url, fast);
    }

    #[test]
    fn matches_query_terms_in_one_passage_without_partial_words() {
        let terms = search_terms("How do I reset Atlas passwords?");
        assert!(has_matching_passage(
            "To reset Atlas passwords, open the account settings and choose the reset option.",
            &terms,
        ));
        assert!(!has_matching_passage(
            "The Atlas passwordstore supports a preset configuration for administrators.",
            &terms,
        ));
        assert!(!has_matching_passage(
            "To reset passwords, open the account settings and choose the reset option.\n\nAtlas is a product used by organizations of many different sizes.",
            &terms,
        ));
    }

    #[tokio::test]
    async fn matching_passage_releases_batch_after_irrelevant_page() {
        let mut tasks = tokio::task::JoinSet::new();
        let mut pending = std::collections::HashMap::new();
        for (index, (url, content)) in [
            ("https://example.com/slow", None),
            ("https://example.com/unrelated", Some("This page describes account settings and tools for organization administrators.")),
            ("https://example.com/matching", Some("To reset Atlas passwords, open the account settings and choose the reset option.")),
        ].into_iter().enumerate() {
            let task = tasks.spawn(async move {
                let content = match content {
                    Some(text) => {
                        if url.ends_with("/matching") {
                            tokio::time::sleep(Duration::from_millis(10)).await;
                        }
                        text
                    }
                    None => std::future::pending().await,
                };
                Some(FetchedPage {
                    url: url.to_string(),
                    status: "ok".to_string(),
                    title: None,
                    content: Some(content.to_string()),
                    error_reason: None,
                    evidence: Default::default(),
                })
            });
            pending.insert(task.id(), (index, url.to_string()));
        }
        let terms = search_terms("reset Atlas passwords");
        let pages = tokio::time::timeout(
            Duration::from_secs(1),
            collect_fetched_pages(tasks, pending, false, &terms, 1_000, Path::new("")),
        )
        .await
        .expect("matching evidence should release the batch")
        .unwrap();
        assert!(pages
            .iter()
            .any(|page| page.url == "https://example.com/unrelated"));
        assert!(pages
            .iter()
            .any(|page| page.url == "https://example.com/matching"));
    }

    #[test]
    fn resolves_relative_and_absolute_redirects() {
        let base = url::Url::parse("http://example.com/a/b").unwrap();
        let relative = resolve_redirect_target(&base, "../c").unwrap();
        assert_eq!(relative.as_str(), "http://example.com/c");

        let absolute = resolve_redirect_target(&base, "https://other.test/x").unwrap();
        assert_eq!(absolute.as_str(), "https://other.test/x");
    }

    #[test]
    fn rejects_non_http_redirect_targets() {
        let base = url::Url::parse("https://example.com/").unwrap();
        let failure = resolve_redirect_target(&base, "file:///etc/passwd").unwrap_err();
        assert_eq!(failure.status, "ssrf_blocked");
        assert!(!failure.retryable);
    }

    #[test]
    fn retry_backoff_stays_short() {
        assert!(backoff(0) <= Duration::from_millis(400));
        assert_eq!(backoff(9).min(MAX_RETRY_DELAY), MAX_RETRY_DELAY);
    }

    #[test]
    fn expired_deadline_has_no_remaining_budget() {
        let expired = Instant::now() - Duration::from_secs(1);
        assert_eq!(remaining_budget(Some(expired)), Some(Duration::ZERO));
    }
}
