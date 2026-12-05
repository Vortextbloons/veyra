use crate::web_search::fetch_types::MIN_CONTENT_CHARS;
use crate::web_search::fetch_utils::is_cancelled;
use htmd::convert as htmd_convert;
use scraper::{Html, Selector};
use std::time::Instant;

/// Minimal HTML entity decoder for the few common entities YouTube's caption
/// XML uses (`&amp;` `&lt;` `&gt;` `&quot;` `&#39;` `&nbsp;` and numeric refs).
pub(crate) fn decode_html_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '&' {
            out.push(c);
            continue;
        }
        // Collect until ';'
        let mut entity = String::new();
        while let Some(&next) = chars.peek() {
            if next == ';' {
                chars.next();
                break;
            }
            entity.push(next);
            chars.next();
        }
        match entity.as_str() {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            "nbsp" => out.push(' '),
            "#39" => out.push('\''),
            _ => {
                if let Some(stripped) = entity.strip_prefix('#') {
                    if let Ok(code) = stripped.parse::<u32>() {
                        if let Some(ch) = char::from_u32(code) {
                            out.push(ch);
                            continue;
                        }
                    }
                }
                // Unknown entity, keep as-is.
                out.push('&');
                out.push_str(&entity);
                out.push(';');
            }
        }
    }
    out
}

pub(crate) fn strip_html_to_text(html: &str) -> String {
    strip_html_to_text_with_deadline(html, None)
}

pub(crate) fn strip_html_to_text_with_deadline(html: &str, deadline: Option<Instant>) -> String {
    if is_cancelled(deadline) {
        return String::new();
    }
    let document = Html::parse_document(html);
    document
        .root_element()
        .text()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn extract_text_from_html_body(
    html: &str,
    _parsed: &url::Url,
    deadline: Option<Instant>,
) -> Result<(String, Option<String>), &'static str> {
    if is_cancelled(deadline) {
        return Err("cancelled");
    }
    let document = Html::parse_document(html);
    let title = Selector::parse("title")
        .ok()
        .and_then(|sel| document.select(&sel).next())
        .map(|el| compact_whitespace(&el.text().collect::<String>()))
        .filter(|t| !t.is_empty());

    if let Ok(main_sel) = Selector::parse("article, main") {
        if let Some(main_el) = document.select(&main_sel).next() {
            if let Ok(md) = htmd_convert(&main_el.html()) {
                let trimmed = md.trim();
                if trimmed.len() >= MIN_CONTENT_CHARS {
                    return Ok((trimmed.to_string(), title));
                }
            }
        }
    }

    let fallback = extract_paragraphs_from_document(&document, deadline);
    if is_cancelled(deadline) {
        return Err("cancelled");
    }
    if fallback.trim().len() >= MIN_CONTENT_CHARS {
        return Ok((fallback, title));
    }

    let regex = extract_paragraphs_regex(html, deadline);
    if is_cancelled(deadline) {
        return Err("cancelled");
    }
    if regex.trim().len() >= MIN_CONTENT_CHARS {
        return Ok((regex, title));
    }

    let plain = document
        .root_element()
        .text()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if plain.len() >= MIN_CONTENT_CHARS {
        return Ok((plain, title));
    }

    Err("too_little")
}

/// Extracts text from paragraphs, list items, headings, and blockquotes in a
/// parsed `scraper::Html` document, joined with double newlines.
fn extract_paragraphs_from_document(document: &Html, deadline: Option<Instant>) -> String {
    let sel = Selector::parse(
        "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, article, section, td, dt, dd, figcaption",
    )
    .expect("static selector must parse");
    let mut out = String::new();
    for (index, element) in document.select(&sel).enumerate() {
        if index % 32 == 0 && is_cancelled(deadline) {
            return out;
        }
        let mut text = String::new();
        for part in element.text().map(str::trim).filter(|s| !s.is_empty()) {
            if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(part);
        }
        if text.len() >= 20 {
            if !out.is_empty() {
                out.push_str("\n\n");
            }
            out.push_str(&text);
        }
    }
    out
}

/// Case-insensitive ASCII search that returns byte offsets into the original
/// string. Lowercasing the whole document changes byte offsets for non-ASCII
/// text (e.g. `İ` becomes two bytes), so the old approach could slice inside a
/// UTF-8 code point and panic. All needles here are ASCII and start with `<`,
/// which cannot occur inside a multibyte UTF-8 sequence, so offsets are always
/// char boundaries.
fn find_ascii_case_insensitive(haystack: &str, needle: &str, from: usize) -> Option<usize> {
    if needle.is_empty() || from > haystack.len() {
        return None;
    }
    let bytes = haystack.as_bytes();
    let needle = needle.as_bytes();
    let mut i = from;
    while i + needle.len() <= bytes.len() {
        if bytes[i..i + needle.len()]
            .iter()
            .zip(needle)
            .all(|(h, n)| h.eq_ignore_ascii_case(n))
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// Last-resort regex extraction of <p> and other block elements when scraper yields nothing.
fn extract_paragraphs_regex(html: &str, deadline: Option<Instant>) -> String {
    const TAGS: [(&str, &str); 11] = [
        ("<p", "</p>"),
        ("<article", "</article>"),
        ("<section", "</section>"),
        ("<td", "</td>"),
        ("<li", "</li>"),
        ("<h1", "</h1>"),
        ("<h2", "</h2>"),
        ("<h3", "</h3>"),
        ("<h4", "</h4>"),
        ("<h5", "</h5>"),
        ("<h6", "</h6>"),
    ];
    let mut out = String::new();
    let mut i = 0usize;
    'outer: while i < html.len() {
        if is_cancelled(deadline) {
            return out;
        }
        for (tag, close_tag) in TAGS {
            if let Some(abs) = find_ascii_case_insensitive(html, tag, i) {
                if let Some(end) = find_ascii_case_insensitive(html, close_tag, abs + tag.len()) {
                    let block = &html[abs..end];
                    let mut text = String::new();
                    for part in block
                        .split('<')
                        .skip(1)
                        .filter_map(|s| s.split_once('>').map(|(_, after)| after))
                    {
                        if !text.is_empty() {
                            text.push(' ');
                        }
                        text.push_str(part);
                    }
                    let cleaned = compact_whitespace(&text);
                    if cleaned.len() >= 20 {
                        if !out.is_empty() {
                            out.push_str("\n\n");
                        }
                        out.push_str(&cleaned);
                    }
                    i = end + close_tag.len();
                    continue 'outer;
                }
            }
        }
        break;
    }
    out
}

pub(crate) fn compact_whitespace(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for part in text.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(part);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_title_and_article_markdown() {
        let html = r#"
            <html>
              <head><title>  Example   Article </title></head>
              <body>
                <nav>Skip navigation links</nav>
                <article>
                  <h1>Main Heading</h1>
                  <p>This is a sufficiently long paragraph describing an interesting technical topic in detail so that it exceeds the minimum content threshold easily.</p>
                  <p>Here is a second paragraph with even more substantive information to verify that article extraction preserves structure and text.</p>
                </article>
              </body>
            </html>
        "#;
        let url = url::Url::parse("https://example.com/post").unwrap();
        let (content, title) = extract_text_from_html_body(html, &url, None).unwrap();
        assert_eq!(title.as_deref(), Some("Example Article"));
        assert!(content.contains("Main Heading"));
        assert!(content.contains("interesting technical topic"));
    }

    #[test]
    fn falls_back_to_paragraphs_without_article_tag() {
        let html = r#"
            <html>
              <head><title>Plain Page</title></head>
              <body>
                <div>
                  <p>First paragraph with enough content to pass the minimum length filter for paragraph extraction in scraper fallback mode.</p>
                  <p>Second paragraph continuing the explanation so that total extracted characters surpass two hundred characters comfortably.</p>
                </div>
              </body>
            </html>
        "#;
        let url = url::Url::parse("https://example.com/plain").unwrap();
        let (content, title) = extract_text_from_html_body(html, &url, None).unwrap();
        assert_eq!(title.as_deref(), Some("Plain Page"));
        assert!(content.contains("First paragraph"));
        assert!(content.contains("Second paragraph"));
    }

    #[test]
    fn regex_fallback_handles_multibyte_text_before_tags() {
        // Lowercasing this HTML would change byte offsets (İ -> "i̇"), which
        // previously made the regex fallback slice inside a code point.
        let html = "İstanbul — 世界 <P>Bu paragraf yeterince uzun ve Türkçe karakterler içeriyor, böylece bayt indeksleri güvenli olmalı.</P>";
        let extracted = extract_paragraphs_regex(html, None);
        assert!(extracted.contains("Türkçe karakterler"));
    }

    #[test]
    fn ascii_case_insensitive_search_preserves_byte_offsets() {
        let html = "İ <DiV>merhaba</div>";
        assert_eq!(find_ascii_case_insensitive(html, "<div", 0), Some(3));
        assert_eq!(find_ascii_case_insensitive(html, "</DIV>", 8), Some(15));
    }
}
