use crate::document_extraction::{
    extract_docx_text, extract_epub_text, extract_pdf_text, extract_pptx_text, extract_xlsx_text,
    EpubSpineMode,
};
use crate::web_search::fetch_html::strip_html_to_text;
use crate::web_search::fetch_types::{FetchedPage, MIN_CONTENT_CHARS};
use crate::web_search::fetch_utils::{
    contains_ole_compound_signature, is_legacy_office_url, is_zip_archive, make_error_page,
    truncate_at_sentence_boundary, url_has_extension,
};

#[derive(Clone, Copy)]
pub(crate) enum OfficeKind {
    Pdf,
    Docx,
    Xlsx,
    Pptx,
    Epub,
}

impl OfficeKind {
    fn source_type(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Docx => "docx",
            Self::Xlsx => "xlsx",
            Self::Pptx => "pptx",
            Self::Epub => "epub",
        }
    }

    fn extraction_method(self) -> &'static str {
        match self {
            Self::Pdf => "pdf_extract",
            Self::Docx => "docx_extract",
            Self::Xlsx => "xlsx_extract",
            Self::Pptx => "pptx_extract",
            Self::Epub => "epub_extract",
        }
    }

    fn extract(self, bytes: &[u8]) -> Result<String, String> {
        match self {
            Self::Pdf => extract_pdf_text(bytes),
            Self::Docx => extract_docx_text(bytes),
            Self::Xlsx => extract_xlsx_text(bytes),
            Self::Pptx => extract_pptx_text(bytes),
            Self::Epub => extract_epub_text(bytes, strip_html_to_text, EpubSpineMode::Lenient),
        }
    }
}

pub(crate) fn is_docx_url(url: &str) -> bool {
    url_has_extension(url, ".docx")
        || url
            .to_lowercase()
            .contains("officedocument.wordprocessingml")
}

pub(crate) fn is_pptx_url(url: &str) -> bool {
    url_has_extension(url, ".pptx") || url.to_lowercase().contains("officedocument.presentationml")
}

pub(crate) fn is_xlsx_url(url: &str) -> bool {
    url_has_extension(url, ".xlsx") || url.to_lowercase().contains("officedocument.spreadsheetml")
}

pub(crate) fn is_epub_url(url: &str) -> bool {
    url_has_extension(url, ".epub")
}

pub(crate) fn is_office_url(url: &str) -> bool {
    is_docx_url(url) || is_pptx_url(url) || is_xlsx_url(url) || is_legacy_office_url(url)
}

/// One dispatch point for document extraction. Callers pass the already
/// classified kind instead of going through per-format wrapper functions.
pub(crate) fn handle_document(
    kind: OfficeKind,
    url: &str,
    bytes: &[u8],
    max_chars: usize,
    cache_dir: &std::path::Path,
) -> FetchedPage {
    finish_document(kind, url, kind.extract(bytes), max_chars, cache_dir)
}

fn finish_document(
    kind: OfficeKind,
    url: &str,
    extracted: Result<String, String>,
    max_chars: usize,
    cache_dir: &std::path::Path,
) -> FetchedPage {
    let text = match extracted {
        Ok(text) => text,
        Err(error) => return make_error_page(url, max_chars, "extraction", &error, cache_dir),
    };
    let trimmed = text.trim();
    if trimmed.is_empty() && matches!(kind, OfficeKind::Epub) {
        return make_error_page(
            url,
            max_chars,
            "extraction",
            "EPUB contains no extractable text content",
            cache_dir,
        );
    }
    if trimmed.is_empty()
        || (trimmed.len() < MIN_CONTENT_CHARS && !matches!(kind, OfficeKind::Xlsx))
    {
        return make_error_page(
            url,
            max_chars,
            "extraction",
            &format!(
                "{} text extraction returned too little content",
                kind.source_type().to_uppercase()
            ),
            cache_dir,
        );
    }

    let content = if matches!(kind, OfficeKind::Xlsx) {
        let cut = super::fetch_utils::byte_index_at_char_limit(trimmed, max_chars);
        if cut < trimmed.len() {
            trimmed[..cut]
                .rsplit_once('\n')
                .map_or("", |(lines, _)| lines)
                .to_string()
        } else {
            trimmed.to_string()
        }
    } else {
        truncate_at_sentence_boundary(trimmed, max_chars)
    };
    let truncated = content.len() < trimmed.len();
    FetchedPage {
        url: url.to_string(),
        status: "ok".into(),
        title: Some(url.to_string()),
        content: Some(content),
        error_reason: None,
        evidence: super::fetch_types::PageEvidence {
            source_type: Some(kind.source_type().into()),
            extraction_method: Some(kind.extraction_method().into()),
            truncated,
            ..Default::default()
        },
    }
}

pub(crate) fn fetch_office_document(
    url: &str,
    served_url: &str,
    content_type: &str,
    bytes: &[u8],
    max_chars: usize,
    cache_dir: &std::path::Path,
) -> FetchedPage {
    if contains_ole_compound_signature(bytes) && !is_zip_archive(bytes) {
        if [served_url, url]
            .iter()
            .any(|address| url_has_extension(address, ".xls") || is_xlsx_url(address))
            || content_type.contains("ms-excel")
            || content_type.contains("spreadsheetml")
        {
            return handle_document(OfficeKind::Xlsx, url, bytes, max_chars, cache_dir);
        }
        return make_error_page(
            url,
            max_chars,
            "extraction",
            "Legacy binary Office format (.doc/.ppt) is not supported; try a PDF or DOCX link",
            cache_dir,
        );
    }

    if content_type.contains("spreadsheetml") || is_xlsx_url(served_url) || is_xlsx_url(url) {
        return handle_document(OfficeKind::Xlsx, url, bytes, max_chars, cache_dir);
    }
    if content_type.contains("presentationml") || is_pptx_url(served_url) || is_pptx_url(url) {
        return handle_document(OfficeKind::Pptx, url, bytes, max_chars, cache_dir);
    }
    handle_document(OfficeKind::Docx, url, bytes, max_chars, cache_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn cache_dir() -> std::path::PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "veyra-fetch-documents-{}-{nonce}",
            std::process::id()
        ))
    }

    #[test]
    fn finalizes_web_document_results_with_extraction_metadata() {
        let cache_dir = cache_dir();
        let url = "https://example.com/report.docx";
        let text = format!("Veyra marker. {}", "supporting text ".repeat(20));
        let page = finish_document(OfficeKind::Docx, url, Ok(text), 120, &cache_dir);

        assert_eq!(page.status, "ok");
        assert_eq!(page.evidence.source_type.as_deref(), Some("docx"));
        assert_eq!(
            page.evidence.extraction_method.as_deref(),
            Some("docx_extract")
        );
        assert!(page.evidence.truncated);
        assert!(page.content.as_deref().unwrap().len() <= 120);
    }

    #[test]
    fn preserves_web_empty_content_errors() {
        let cache_dir = cache_dir();
        let epub = finish_document(
            OfficeKind::Epub,
            "https://example.com/book.epub",
            Ok(String::new()),
            1_000,
            &cache_dir,
        );
        assert_eq!(
            epub.error_reason.as_deref(),
            Some("EPUB contains no extractable text content")
        );

        let docx = finish_document(
            OfficeKind::Docx,
            "https://example.com/report.docx",
            Ok(String::new()),
            1_000,
            &cache_dir,
        );
        assert_eq!(
            docx.error_reason.as_deref(),
            Some("DOCX text extraction returned too little content")
        );
        std::fs::remove_dir_all(cache_dir).unwrap();
    }
}
