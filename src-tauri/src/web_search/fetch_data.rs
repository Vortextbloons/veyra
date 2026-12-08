use super::fetch_utils::byte_index_at_char_limit;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DataFormat {
    Csv,
    Tsv,
    Json,
}

impl DataFormat {
    pub(crate) fn detect(content_type: &str, url: &url::Url) -> Option<Self> {
        let mime = content_type.split(';').next().unwrap_or("").trim();
        match mime {
            "text/csv" | "application/csv" => Some(Self::Csv),
            "text/tab-separated-values" => Some(Self::Tsv),
            "application/json" => Some(Self::Json),
            other if other.ends_with("+json") => Some(Self::Json),
            "" | "application/octet-stream" | "text/plain" | "application/vnd.ms-excel" => {
                let path = url.path().to_ascii_lowercase();
                let extension = path.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
                match extension {
                    "csv" => Some(Self::Csv),
                    "tsv" => Some(Self::Tsv),
                    "json" => Some(Self::Json),
                    _ => None,
                }
            }
            _ => None,
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Tsv => "tsv",
            Self::Json => "json",
        }
    }

    pub(crate) fn preview(
        self,
        bytes: &[u8],
        max_chars: usize,
    ) -> Result<(String, bool), &'static str> {
        let text = std::str::from_utf8(bytes)
            .map_err(|_| "Data export is not valid UTF-8")?
            .trim_start_matches('\u{feff}');
        if text.trim().is_empty() {
            return Err("Data export is empty");
        }
        let cut = byte_index_at_char_limit(text, max_chars);
        let prefix = &text[..cut];
        if prefix
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\t' | '\r' | '\n'))
            || prefix.trim_start().starts_with('<')
        {
            return Err("Response is not a readable data export");
        }
        if self == Self::Json {
            serde_json::from_str::<serde::de::IgnoredAny>(text)
                .map_err(|_| "Response is not valid JSON")?;
            return Ok((prefix.to_string(), cut < text.len()));
        }

        let last_record = delimited_record_end(prefix, cut == text.len(), self == Self::Csv);
        if last_record == 0 {
            return Err("No complete data rows fit in the preview");
        }
        Ok((prefix[..last_record].to_string(), last_record < text.len()))
    }
}

/// Limit the preview to full records, including CSV records with quoted line breaks.
fn delimited_record_end(text: &str, is_complete: bool, is_csv: bool) -> usize {
    let mut quoted = false;
    let mut end = 0;
    let bytes = text.as_bytes();
    for (index, byte) in bytes.iter().enumerate() {
        match byte {
            b'"' if is_csv => quoted = !quoted,
            b'\n' if !quoted => end = index + 1,
            b'\r' if !quoted && bytes.get(index + 1) != Some(&b'\n') => end = index + 1,
            _ => {}
        }
    }
    if is_complete && !quoted {
        text.len()
    } else {
        end
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_machine_exports_by_mime_or_extension() {
        let csv = url::Url::parse("https://example.com/export.csv?version=2").unwrap();
        assert_eq!(
            DataFormat::detect("application/octet-stream", &csv),
            Some(DataFormat::Csv)
        );
        assert_eq!(DataFormat::detect("text/html", &csv), None);
        assert_eq!(
            DataFormat::detect("application/json; charset=utf-8", &csv),
            Some(DataFormat::Json)
        );
        assert_eq!(
            DataFormat::Json
                .preview(br#"{"rows":[[2020,12]]}"#, 500)
                .unwrap()
                .1,
            false
        );
    }

    #[test]
    fn keeps_empty_columns_and_whole_csv_records_when_truncating() {
        let csv = "site,year,count\r\nA,,12\r\n\"B\r\nstation\",2024,19\r\nC,2025,23";
        let end = csv.find("C,").unwrap();
        let (preview, truncated) = DataFormat::Csv.preview(csv.as_bytes(), end + 4).unwrap();
        assert_eq!(preview, &csv[..end]);
        assert!(truncated);
        assert!(DataFormat::Csv
            .preview(b"<html>not a CSV</html>", 500)
            .is_err());
        assert!(DataFormat::Json.preview(b"{broken}", 500).is_err());
    }
}
