use crate::web_search::fetch_cache;
use crate::web_search::fetch_html::{
    extract_text_from_html_body, strip_html_to_text_with_deadline,
};
use crate::web_search::fetch_security::fetch_validated_body;
use crate::web_search::fetch_types::{FetchedPage, FetchRequest, MIN_CONTENT_CHARS, YOUTUBE_CACHE_TTL_SECS};
use crate::web_search::fetch_utils::{
    is_cancelled, transient_error_page, truncate_at_sentence_boundary, FetchIoError,
};
use std::time::{Duration, Instant};

struct QwenError {
    status: &'static str,
    reason: String,
}

impl QwenError {
    fn from_io(error: FetchIoError, context: &str) -> Self {
        Self {
            status: error.status,
            reason: format!("{context}: {}", error.reason),
        }
    }
}

pub(crate) fn is_qwen_ai_blog_url(parsed: &url::Url) -> bool {
    let host = parsed
        .host_str()
        .map(|h| h.to_lowercase())
        .unwrap_or_default();
    matches!(host.as_str(), "qwen.ai" | "www.qwen.ai") && parsed.path().starts_with("/blog")
}

fn extract_qwen_blog_id(parsed: &url::Url) -> Option<String> {
    for (key, value) in parsed.query_pairs() {
        if key == "id" && !value.is_empty() {
            return Some(value.into_owned());
        }
    }
    let slug = parsed.path().strip_prefix("/blog")?.trim_start_matches('/');
    if slug.is_empty() {
        return None;
    }
    Some(slug.split('/').next().unwrap_or("").to_string())
}

fn qwen_article_id_variants(id: &str) -> Vec<String> {
    let mut variants = vec![id.to_string()];
    let dotted = id.replace('-', ".");
    if dotted != id {
        variants.push(dotted);
    }
    let dashed = id.replace('.', "-");
    if dashed != id {
        variants.push(dashed);
    }
    if let Some(stripped) = id.strip_suffix("-plus") {
        let normalized = stripped.replace('-', ".");
        if !variants.iter().any(|v| v == &normalized) {
            variants.push(normalized);
        }
    }
    variants
}

fn random_request_id() -> String {
    let mut bytes = [0u8; 16];
    let _ = getrandom::fill(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
    )
}

async fn parse_json_body(bytes: Vec<u8>, context: &str) -> Result<serde_json::Value, QwenError> {
    tauri::async_runtime::spawn_blocking(move || serde_json::from_slice::<serde_json::Value>(&bytes))
        .await
        .map_err(|e| QwenError {
            status: "extraction",
            reason: format!("{context} task failed: {e}"),
        })?
        .map_err(|e| QwenError {
            status: "extraction",
            reason: format!("{context} JSON parse failed: {e}"),
        })
}

async fn fetch_qwen_v2_article(
    article_id: &str,
    deadline: Option<Instant>,
    timeout: Duration,
) -> Result<(String, String), QwenError> {
    let request_id = random_request_id();
    let api_url = format!(
        "https://qwen.ai/api/v2/article/?language=en-US&path={}&type=qwen_ai",
        url::form_urlencoded::byte_serialize(article_id.as_bytes()).collect::<String>()
    );
    let parsed = url::Url::parse(&api_url).map_err(|e| QwenError {
        status: "invalid_url",
        reason: e.to_string(),
    })?;
    let bytes = fetch_validated_body(&parsed, deadline, timeout, reqwest::Method::GET, |r| {
        r.header("Accept", "application/json")
            .header("X-Request-Id", request_id)
    })
    .await
    .map_err(|e| QwenError::from_io(e, "Qwen article API request failed"))?;

    let payload = parse_json_body(bytes, "Qwen article API").await?;
    let data = payload
        .get("data")
        .ok_or_else(|| QwenError {
            status: "extraction",
            reason: "Qwen article API missing data".into(),
        })?;
    let title = data
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let content = data
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if content.len() < MIN_CONTENT_CHARS {
        return Err(QwenError {
            status: "extraction",
            reason: "Qwen article API returned empty content".into(),
        });
    }

    Ok((title, content))
}

async fn fetch_qwen_page_config_article(
    article_id: &str,
    deadline: Option<Instant>,
    timeout: Duration,
) -> Result<(String, String), QwenError> {
    let request_id = random_request_id();
    let api_url = format!(
        "https://qwen.ai/api/page_config?id={}&code=research.research-list",
        url::form_urlencoded::byte_serialize(article_id.as_bytes()).collect::<String>()
    );
    let parsed = url::Url::parse(&api_url).map_err(|e| QwenError {
        status: "invalid_url",
        reason: e.to_string(),
    })?;
    let bytes = fetch_validated_body(&parsed, deadline, timeout, reqwest::Method::GET, |r| {
        r.header("Accept", "application/json")
            .header("X-Request-Id", request_id)
    })
    .await
    .map_err(|e| QwenError::from_io(e, "Qwen page_config request failed"))?;

    let items = parse_json_body(bytes, "Qwen page_config").await?;
    let items = items.as_array().ok_or_else(|| QwenError {
        status: "extraction",
        reason: "Qwen page_config returned unexpected JSON".into(),
    })?;
    let item = items
        .iter()
        .find(|entry| entry.get("id").and_then(|v| v.as_str()) == Some(article_id))
        .ok_or_else(|| QwenError {
            status: "extraction",
            reason: "Article not found in Qwen research list".into(),
        })?;

    let title = item
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or(article_id)
        .to_string();
    let description = item
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let introduction = item
        .get("introduction")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // HTML-to-text is CPU work: keep it off the async runtime, and give the
    // closure the deadline so it can stop early when the batch has expired.
    let content = tauri::async_runtime::spawn_blocking(move || {
        let mut parts: Vec<String> = Vec::new();
        if !description.trim().is_empty() {
            parts.push(strip_html_to_text_with_deadline(&description, deadline));
        }
        if !introduction.trim().is_empty() {
            parts.push(strip_html_to_text_with_deadline(&introduction, deadline));
        }
        parts.join("\n\n").trim().to_string()
    })
    .await
    .map_err(|e| QwenError {
        status: "extraction",
        reason: format!("Qwen page_config extraction task failed: {e}"),
    })?;
    if content.len() < MIN_CONTENT_CHARS {
        return Err(QwenError {
            status: "extraction",
            reason: "Qwen page_config article content is too short".into(),
        });
    }

    Ok((title, content))
}

/// Probe all candidate URLs at once. The first usable result wins and the
/// remaining tasks are aborted when the `JoinSet` is dropped; previously up to
/// eight candidates were awaited serially for as long as ~200 seconds.
async fn fetch_qwen_ai_blog_article(
    article_id: &str,
    deadline: Option<Instant>,
    timeout: Duration,
) -> Result<(String, String), QwenError> {
    if is_cancelled(deadline) {
        return Err(QwenError {
            status: "timeout",
            reason: "Fetch time budget exhausted".into(),
        });
    }

    let variants = qwen_article_id_variants(article_id);
    let mut tasks = tokio::task::JoinSet::new();
    for candidate in &variants {
        let candidate = candidate.clone();
        tasks.spawn(async move { fetch_qwen_v2_article(&candidate, deadline, timeout).await });
    }
    for candidate in &variants {
        let candidate = candidate.clone();
        tasks.spawn(async move {
            fetch_qwen_page_config_article(&candidate, deadline, timeout).await
        });
    }

    let mut last_err = QwenError {
        status: "extraction",
        reason: "No Qwen article API candidates".into(),
    };
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok(Ok(result)) => return Ok(result),
            Ok(Err(error)) => last_err = error,
            Err(error) => {
                last_err = QwenError {
                    status: "extraction",
                    reason: format!("Qwen candidate task failed: {error}"),
                }
            }
        }
    }
    Err(last_err)
}

pub(crate) async fn handle_qwen_ai_blog(
    req: &FetchRequest,
    parsed: &url::Url,
) -> FetchedPage {
    let url = &req.url;
    let max_chars = req.max_chars;
    let deadline = req.deadline;
    let timeout = Duration::from_secs(req.timeout_secs.clamp(2, 30));

    if let Some(cached) = fetch_cache::read(url, max_chars, &req.cache_dir) {
        if cached.status == "ok" {
            return FetchedPage {
                url: cached.url,
                status: cached.status,
                title: cached.title,
                content: cached.content,
                error_reason: None,
                source_type: Some("webpage".into()),
                extraction_method: Some("qwen_api".into()),
                char_count: None,
            };
        }
    }

    let fail = |status: &str, reason: &str| transient_error_page(url, status, reason);

    let article_id = match extract_qwen_blog_id(parsed) {
        Some(id) if !id.is_empty() => id,
        _ => {
            return fail(
                "invalid_url",
                "Could not extract Qwen blog article id from URL",
            );
        }
    };

    let (api_title, html_content) = match fetch_qwen_ai_blog_article(&article_id, deadline, timeout).await
    {
        Ok(result) => result,
        Err(error) => return fail(error.status, &error.reason),
    };

    let parsed_api = url::Url::parse("https://qwen.ai/").unwrap_or_else(|_| parsed.clone());
    let extraction = tauri::async_runtime::spawn_blocking(move || {
        if is_cancelled(deadline) {
            return Err("cancelled");
        }
        match extract_text_from_html_body(&html_content, &parsed_api, deadline) {
            Ok(result) => Ok(result),
            Err(_) => {
                let plain = strip_html_to_text_with_deadline(&html_content, deadline);
                if plain.len() < MIN_CONTENT_CHARS {
                    Err("too_little")
                } else {
                    Ok((plain, None))
                }
            }
        }
    })
    .await;
    let (content, extracted_title) = match extraction {
        Ok(Ok(result)) => result,
        Ok(Err("cancelled")) => return fail("timeout", "Fetch time budget exhausted"),
        Ok(Err(_)) => {
            return fail(
                "extraction",
                "Qwen article content could not be extracted to readable text",
            )
        }
        Err(e) => return fail("extraction", &format!("Qwen extraction task failed: {e}")),
    };

    let title = extracted_title
        .filter(|t| !t.trim().is_empty())
        .unwrap_or(api_title);
    let content = truncate_at_sentence_boundary(content.trim(), max_chars);

    let entry = fetch_cache::CachedEntry {
        url: url.to_string(),
        fetched_at_unix: fetch_cache::now_unix_static(),
        ttl_secs: YOUTUBE_CACHE_TTL_SECS,
        status: "ok".into(),
        title: Some(title.clone()),
        content: Some(content.clone()),
        error_reason: None,
        max_chars,
    };
    if let Err(e) = fetch_cache::write(url, max_chars, &entry, &req.cache_dir) {
        eprintln!("[web_fetch] qwen cache write failed: {e}");
    }

    FetchedPage {
        url: url.to_string(),
        status: "ok".into(),
        title: Some(title),
        content: Some(content),
        error_reason: None,
        source_type: Some("webpage".into()),
        extraction_method: Some("qwen_api".into()),
        char_count: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_article_id_variants() {
        assert_eq!(
            qwen_article_id_variants("qwen3-8b-plus"),
            vec!["qwen3-8b-plus", "qwen3.8b.plus", "qwen3.8b"]
        );
        assert_eq!(qwen_article_id_variants("qwen3.5"), vec!["qwen3.5", "qwen3-5"]);
    }

    #[test]
    fn recognizes_qwen_blog_urls_only() {
        assert!(is_qwen_ai_blog_url(
            &url::Url::parse("https://qwen.ai/blog?id=abc").unwrap()
        ));
        assert!(!is_qwen_ai_blog_url(
            &url::Url::parse("https://qwen.ai/docs").unwrap()
        ));
    }
}
