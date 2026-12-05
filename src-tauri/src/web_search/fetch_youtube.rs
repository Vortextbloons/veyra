use crate::web_search::fetch_cache;
use crate::web_search::fetch_html::decode_html_entities;
use crate::web_search::fetch_security::{fetch_validated_body, ssrf_check_with_deadline};
use crate::web_search::fetch_types::{
    FetchedPage, FetchRequest, INNERTUBE_ANDROID_UA, INNERTUBE_PLAYER_URL, MIN_CONTENT_CHARS,
    YOUTUBE_CACHE_TTL_SECS,
};
use crate::web_search::fetch_utils::{
    decode_utf8_lossy, is_cancelled, transient_error_page, truncate_at_sentence_boundary,
    FetchIoError,
};
use scraper::{Html, Selector};
use std::time::{Duration, Instant};

struct YoutubeError {
    status: &'static str,
    reason: String,
}

impl YoutubeError {
    fn from_io(error: FetchIoError, context: &str) -> Self {
        Self {
            status: error.status,
            reason: format!("{context}: {}", error.reason),
        }
    }
}

pub(crate) fn is_youtube_url(parsed: &url::Url) -> bool {
    let host = parsed
        .host_str()
        .map(|h| h.to_lowercase())
        .unwrap_or_default();
    matches!(
        host.as_str(),
        "youtube.com" | "www.youtube.com" | "m.youtube.com" | "music.youtube.com" | "youtu.be"
    )
}

fn is_valid_youtube_id(s: &str) -> bool {
    s.len() == 11
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn extract_youtube_video_id(url_str: &str) -> Option<String> {
    let parsed = url::Url::parse(url_str).ok()?;
    let host = parsed.host_str()?.to_lowercase();
    if host.contains("youtube.com") {
        if let Some((_, v)) = parsed.query_pairs().find(|(k, _)| k == "v") {
            if is_valid_youtube_id(&v) {
                return Some(v.into_owned());
            }
        }
        for prefix in ["/shorts/", "/embed/", "/live/", "/v/"] {
            if let Some(rest) = parsed.path().strip_prefix(prefix) {
                let id = rest.split(['/', '?', '#', '&']).next().unwrap_or("");
                if is_valid_youtube_id(id) {
                    return Some(id.to_string());
                }
            }
        }
    } else if host == "youtu.be" {
        let id = parsed
            .path()
            .trim_start_matches('/')
            .split(['/', '?', '#', '&'])
            .next()
            .unwrap_or("");
        if is_valid_youtube_id(id) {
            return Some(id.to_string());
        }
    }
    None
}

/// Parse SRT-format caption text into plain lines, stripping timestamps.
fn parse_srt_captions(body: &str, deadline: Option<Instant>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (index, raw_line) in body.lines().enumerate() {
        if index % 64 == 0 && is_cancelled(deadline) {
            return out;
        }
        let line = raw_line.trim();
        if line.is_empty() || line.contains("-->") {
            continue;
        }
        // Strip SRT cue numbers (digit-only lines). They can appear before or
        // after a timestamp line depending on the exporter.
        if line.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        out.push(line.to_string());
    }
    out
}

/// Extract a JSON object assigned to a JS global such as
/// `var ytInitialPlayerResponse = {...}` from inline page scripts.
fn extract_inline_js_json(
    html: &str,
    global_name: &str,
    deadline: Option<Instant>,
) -> Option<serde_json::Value> {
    let token = format!("var {global_name} = ");
    let start_index = html.find(&token)?;
    let json_start = start_index + token.len();
    let bytes = html.as_bytes();
    let mut i = json_start;
    while i < bytes.len() && bytes[i] != b'{' {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    let start = i;
    let mut depth: i32 = 0;
    let mut in_string = false;
    let mut escape = false;
    while i < bytes.len() {
        if (i - start) % 4096 == 0 && is_cancelled(deadline) {
            return None;
        }
        let c = bytes[i];
        if escape {
            escape = false;
        } else if c == b'\\' {
            escape = true;
        } else if c == b'"' {
            in_string = !in_string;
        } else if !in_string {
            if c == b'{' {
                depth += 1;
            } else if c == b'}' {
                depth -= 1;
                if depth == 0 {
                    // `{` and `}` are ASCII, so both offsets are char boundaries.
                    return serde_json::from_str(&html[start..=i]).ok();
                }
            }
        }
        i += 1;
    }
    None
}

async fn fetch_youtube_player_innertube(
    video_id: &str,
    deadline: Option<Instant>,
    timeout: Duration,
) -> Result<serde_json::Value, YoutubeError> {
    let parsed = url::Url::parse(INNERTUBE_PLAYER_URL)
        .map_err(|e| YoutubeError { status: "invalid_url", reason: e.to_string() })?;
    let body = serde_json::json!({
        "context": {
            "client": {
                "clientName": "ANDROID",
                "clientVersion": "20.10.38"
            }
        },
        "videoId": video_id
    })
    .to_string();
    let bytes = fetch_validated_body(
        &parsed,
        deadline,
        timeout,
        reqwest::Method::POST,
        |request| {
            request
                .header("Content-Type", "application/json")
                .header("User-Agent", INNERTUBE_ANDROID_UA)
                .body(body)
        },
    )
    .await
    .map_err(|e| YoutubeError::from_io(e, "YouTube InnerTube player request failed"))?;

    tauri::async_runtime::spawn_blocking(move || {
        serde_json::from_slice::<serde_json::Value>(&bytes)
    })
    .await
    .map_err(|e| YoutubeError {
        status: "extraction",
        reason: format!("YouTube InnerTube player task failed: {e}"),
    })?
    .map_err(|e| YoutubeError {
        status: "extraction",
        reason: format!("YouTube InnerTube player JSON parse failed: {e}"),
    })
}

async fn fetch_youtube_player_from_watch_page(
    video_id: &str,
    deadline: Option<Instant>,
    timeout: Duration,
) -> Result<serde_json::Value, YoutubeError> {
    let watch_url = url::Url::parse(&format!("https://www.youtube.com/watch?v={video_id}"))
        .map_err(|e| YoutubeError { status: "invalid_url", reason: e.to_string() })?;
    let bytes = fetch_validated_body(&watch_url, deadline, timeout, reqwest::Method::GET, |r| {
        r.header("Accept-Language", "en-US,en;q=0.9")
    })
    .await
    .map_err(|e| YoutubeError::from_io(e, "YouTube watch page request failed"))?;
    let page_html = decode_utf8_lossy(bytes);

    tauri::async_runtime::spawn_blocking(move || {
        extract_inline_js_json(&page_html, "ytInitialPlayerResponse", deadline)
    })
    .await
    .map_err(|e| YoutubeError {
        status: "extraction",
        reason: format!("YouTube watch page extraction task failed: {e}"),
    })?
    .ok_or_else(|| YoutubeError {
        status: "extraction",
        reason: "Could not find player response in YouTube watch page (video may be private, age-restricted, or the page structure has changed)".into(),
    })
}

async fn fetch_youtube_player_response(
    video_id: &str,
    deadline: Option<Instant>,
    timeout: Duration,
) -> Result<serde_json::Value, YoutubeError> {
    if let Ok(player) = fetch_youtube_player_innertube(video_id, deadline, timeout).await {
        if player
            .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")
            .and_then(|v| v.as_array())
            .is_some_and(|tracks| !tracks.is_empty())
        {
            return Ok(player);
        }
    }
    fetch_youtube_player_from_watch_page(video_id, deadline, timeout).await
}

fn youtube_title_from_player(player: &serde_json::Value) -> String {
    player
        .get("videoDetails")
        .and_then(|d| d.get("title"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_string()
}

/// Pick the best caption track URL from a player response. Prefers manual
/// English captions, then any English track, then the first available track.
fn pick_caption_track_url(player: &serde_json::Value) -> Option<String> {
    let tracks = player
        .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")?
        .as_array()?;
    if tracks.is_empty() {
        return None;
    }

    let base_url = |track: &serde_json::Value| {
        track
            .get("baseUrl")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    };

    for track in tracks {
        let lang = track
            .get("languageCode")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let kind = track.get("kind").and_then(|v| v.as_str());
        if lang == "en" && kind != Some("asr") {
            if let Some(url) = base_url(track) {
                return Some(url);
            }
        }
    }

    for track in tracks {
        if track.get("languageCode").and_then(|v| v.as_str()) == Some("en") {
            if let Some(url) = base_url(track) {
                return Some(url);
            }
        }
    }

    base_url(&tracks[0])
}

fn parse_caption_body(body: &str, deadline: Option<Instant>) -> Vec<String> {
    if !body.trim_start().starts_with('<') {
        return parse_srt_captions(body, deadline);
    }

    let document = Html::parse_document(body);

    if let Ok(p_sel) = Selector::parse("p") {
        let lines: Vec<String> = document
            .select(&p_sel)
            .map(|el| decode_html_entities(&el.text().collect::<String>()))
            .filter(|s| !s.trim().is_empty())
            .collect();
        if !lines.is_empty() {
            return lines;
        }
    }
    if is_cancelled(deadline) {
        return Vec::new();
    }

    if let Ok(text_sel) = Selector::parse("text") {
        let lines: Vec<String> = document
            .select(&text_sel)
            .map(|el| decode_html_entities(&el.text().collect::<String>()))
            .filter(|s| !s.trim().is_empty())
            .collect();
        if !lines.is_empty() {
            return lines;
        }
    }

    Vec::new()
}

pub(crate) async fn handle_youtube(req: &FetchRequest) -> FetchedPage {
    let url = &req.url;
    let max_chars = req.max_chars;
    let deadline = req.deadline;
    let timeout = Duration::from_secs(req.timeout_secs.clamp(2, 30));

    // Only serve successful YouTube transcripts from cache. Errors are not
    // cached here so handler upgrades and transient failures can retry.
    if let Some(cached) = fetch_cache::read(url, max_chars, &req.cache_dir) {
        if cached.status == "ok" {
            return FetchedPage {
                url: cached.url,
                status: cached.status,
                title: cached.title,
                content: cached.content,
                error_reason: None,
                source_type: Some("youtube".into()),
                extraction_method: Some("youtube_captions".into()),
                char_count: None,
            };
        }
    }

    let fail = |status: &str, reason: &str| transient_error_page(url, status, reason);

    let video_id = match extract_youtube_video_id(url) {
        Some(id) => id,
        None => return fail("invalid_url", "Could not extract YouTube video ID from URL"),
    };

    let player = match fetch_youtube_player_response(&video_id, deadline, timeout).await {
        Ok(p) => p,
        Err(error) => return fail(error.status, &error.reason),
    };

    let title = youtube_title_from_player(&player);

    let caption_url = match pick_caption_track_url(&player) {
        Some(u) => u,
        None => {
            return fail("extraction", "YouTube video has no captions available");
        }
    };

    // Caption URLs come from remote JSON: they must be checked like any other
    // fetched URL (scheme, private ranges and DNS/pinning), and read with the
    // same body cap and deadline as ordinary pages.
    let caption_parsed = match url::Url::parse(&caption_url) {
        Ok(parsed) => parsed,
        Err(e) => return fail("invalid_url", &format!("Invalid YouTube caption URL: {e}")),
    };
    if let Err(reason) = ssrf_check_with_deadline(&caption_parsed, deadline).await {
        let status = if reason.contains("budget") || reason.contains("timed out") {
            "timeout"
        } else {
            "ssrf_blocked"
        };
        return fail(status, &reason);
    }

    let caption_bytes = match fetch_validated_body(
        &caption_parsed,
        deadline,
        timeout,
        reqwest::Method::GET,
        |r| r,
    )
    .await
    {
        Ok(bytes) => bytes,
        Err(error) => return fail(error.status, &error.reason),
    };
    let caption_body = decode_utf8_lossy(caption_bytes);
    let lines = match tauri::async_runtime::spawn_blocking(move || {
        parse_caption_body(&caption_body, deadline)
    })
    .await
    {
        Ok(lines) => lines,
        Err(e) => return fail("extraction", &format!("Caption parsing task failed: {e}")),
    };

    if lines.is_empty() {
        return fail("extraction", "YouTube caption track is empty");
    }

    let transcript: String = lines
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");

    if transcript.len() < MIN_CONTENT_CHARS {
        return fail(
            "extraction",
            "YouTube transcript is too short (likely auto-captions failed)",
        );
    }

    let content = truncate_at_sentence_boundary(&transcript, max_chars);
    let final_title = if !title.is_empty() {
        title
    } else {
        format!("YouTube Video ({video_id})")
    };

    let entry = fetch_cache::CachedEntry {
        url: url.to_string(),
        fetched_at_unix: fetch_cache::now_unix_static(),
        ttl_secs: YOUTUBE_CACHE_TTL_SECS,
        status: "ok".into(),
        title: Some(final_title.clone()),
        content: Some(content.clone()),
        error_reason: None,
        max_chars,
    };
    if let Err(e) = fetch_cache::write(url, max_chars, &entry, &req.cache_dir) {
        eprintln!("[web_fetch] youtube cache write failed: {e}");
    }

    FetchedPage {
        url: url.to_string(),
        status: "ok".into(),
        title: Some(final_title),
        content: Some(content),
        error_reason: None,
        source_type: Some("youtube".into()),
        extraction_method: Some("youtube_captions".into()),
        char_count: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_youtube_ids_from_supported_url_shapes() {
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ").as_deref(),
            Some("dQw4w9WgXcQ")
        );
        assert_eq!(
            extract_youtube_video_id("https://youtu.be/dQw4w9WgXcQ").as_deref(),
            Some("dQw4w9WgXcQ")
        );
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/shorts/dQw4w9WgXcQ").as_deref(),
            Some("dQw4w9WgXcQ")
        );
        assert_eq!(extract_youtube_video_id("https://www.youtube.com/watch?v=../etc"), None);
    }

    #[test]
    fn parses_srt_caption_lines() {
        let srt = "1\n00:00:01,000 --> 00:00:02,000\nHello world\n\n2\n00:00:02,000 --> 00:00:03,000\nSecond line\n";
        assert_eq!(
            parse_srt_captions(srt, None),
            vec!["Hello world".to_string(), "Second line".to_string()]
        );
    }
}
