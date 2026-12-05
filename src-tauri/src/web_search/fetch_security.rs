use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::{Host, Url};

use crate::web_search::fetch_types::{FETCH_CLIENT, MAX_BODY_BYTES, USER_AGENT};
use crate::web_search::fetch_utils::{deadline_remaining, read_body_capped, FetchIoError};

const DNS_LOOKUP_TIMEOUT: Duration = Duration::from_secs(3);

fn is_private_v4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        // Carrier-grade NAT, benchmarking and reserved space are not public hosts.
        || (octets[0] == 100 && (octets[1] & 0xc0) == 64)
        || (octets[0] == 198 && (octets[1] & 0xfe) == 18)
        || octets[0] == 0 // 0.0.0.0/8 ("this network"), includes IPv4-compatible ::1
        || octets[0] >= 240
}

/// Extract an IPv4 address embedded in an IPv6 transition address. Rejecting
/// only `::ffff:a.b.c.d` is not enough: 6to4, Teredo and NAT64 can also
/// encode a private IPv4 destination inside a globally-looking IPv6 address.
fn embedded_ipv4(ip: Ipv6Addr) -> Option<Ipv4Addr> {
    let s = ip.segments();
    let from_words = |hi: u16, lo: u16| {
        Some(Ipv4Addr::new(
            (hi >> 8) as u8,
            hi as u8,
            (lo >> 8) as u8,
            lo as u8,
        ))
    };
    if s[0] == 0x2002 {
        return from_words(s[1], s[2]);
    }
    if s[0] == 0x2001 && s[1] == 0 {
        return from_words(s[2] ^ 0xffff, s[3] ^ 0xffff); // Teredo (client addr is obfuscated)
    }
    if s[0] == 0x0064 && s[1] == 0xff9b {
        return from_words(s[2], s[3]); // NAT64 well-known prefix
    }
    None
}

pub(crate) fn is_private_or_loopback(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_private_v4(v4),
        IpAddr::V6(v6) => {
            // Check native IPv6 ranges first: `::1` also parses as the
            // IPv4-compatible address 0.0.0.1, so canonicalizing it first
            // would hide the loopback.
            if v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00 // unique local
                || (v6.segments()[0] & 0xffc0) == 0xfe80 // link local
            {
                return true;
            }
            // `to_ipv4` canonicalizes IPv4-mapped and IPv4-compatible forms
            // (including `[::ffff:127.0.0.1]`), which `host_str` cannot parse.
            if let Some(v4) = v6.to_ipv4() {
                return is_private_v4(v4);
            }
            embedded_ipv4(v6).is_some_and(is_private_v4)
        }
    }
}

/// Host portion of a URL that still needs DNS resolution.
#[derive(Debug)]
pub(crate) struct DnsTarget {
    /// Exact host to use for the reqwest DNS override (must match the URL host).
    pub host: String,
    /// Hostname without a trailing dot, for the lookup itself.
    pub lookup_host: String,
    pub port: u16,
}

#[derive(Debug)]
pub(crate) enum UrlTarget {
    /// The URL already contains a literal IP; reqwest connects to it directly.
    Literal(IpAddr),
    Dns(DnsTarget),
}

/// Pure (network-free) part of the SSRF check. Keeping this separate makes the
/// important cases unit-testable without DNS or a Tokio runtime.
pub(crate) fn inspect_url_target(parsed: &Url) -> Result<UrlTarget, String> {
    match parsed.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(format!("Unsupported URL scheme: {scheme}"));
        }
    }

    let target = match parsed.host() {
        Some(Host::Ipv4(v4)) => {
            let ip = IpAddr::V4(v4);
            if is_private_or_loopback(ip) {
                return Err("URL points to a private or loopback address".into());
            }
            UrlTarget::Literal(ip)
        }
        Some(Host::Ipv6(v6)) => {
            let ip = IpAddr::V6(v6);
            if is_private_or_loopback(ip) {
                return Err("URL points to a private or loopback address".into());
            }
            UrlTarget::Literal(ip)
        }
        Some(Host::Domain(domain)) => {
            let normalized = domain.trim_end_matches('.').to_lowercase();
            if normalized.is_empty() {
                return Err("URL has no host".into());
            }
            if normalized == "localhost"
                || normalized.ends_with(".localhost")
                || normalized.ends_with(".local")
                || normalized.ends_with(".internal")
            {
                return Err("URL points to a local hostname".into());
            }
            let port = parsed
                .port_or_known_default()
                .ok_or_else(|| "URL has no port".to_string())?;
            UrlTarget::Dns(DnsTarget {
                host: domain.to_string(),
                lookup_host: normalized,
                port,
            })
        }
        None => return Err("URL has no host".into()),
    };

    Ok(target)
}

/// A validated target: every resolved address passed the private-range check,
/// and the request will be pinned to `addr` so the connection cannot be
/// redirected to a different address by a later DNS answer ( rebinding).
pub(crate) struct ValidatedTarget {
    pub host: Option<String>,
    pub addr: IpAddr,
}

pub(crate) async fn resolve_validated_target(
    parsed: &Url,
    deadline: Option<Instant>,
) -> Result<ValidatedTarget, String> {
    if let Some(remaining) = deadline_remaining(deadline) {
        if remaining.is_zero() {
            return Err("Fetch time budget exhausted".into());
        }
    }

    match inspect_url_target(parsed)? {
        UrlTarget::Literal(ip) => Ok(ValidatedTarget {
            host: None,
            addr: ip,
        }),
        UrlTarget::Dns(target) => {
            let remaining = deadline_remaining(deadline)
                .map(|r| r.min(DNS_LOOKUP_TIMEOUT))
                .unwrap_or(DNS_LOOKUP_TIMEOUT);
            if remaining.is_zero() {
                return Err("Fetch time budget exhausted".into());
            }
            let lookup = tokio::net::lookup_host((target.lookup_host.clone(), target.port));
            let resolved = match tokio::time::timeout(remaining, lookup).await {
                Ok(result) => result.map_err(|e| format!("DNS resolution failed: {e}"))?,
                Err(_) => return Err("DNS resolution timed out".into()),
            };
            let addrs: Vec<IpAddr> = resolved.map(|sa| sa.ip()).collect();
            if addrs.is_empty() {
                return Err("DNS resolution returned no addresses".into());
            }
            for ip in &addrs {
                if is_private_or_loopback(*ip) {
                    return Err("URL resolves to a private or loopback address".into());
                }
            }
            let addr = addrs[0];
            Ok(ValidatedTarget {
                host: Some(target.host),
                addr,
            })
        }
    }
}

/// SSRF check without a deadline; internal callers use the deadline-aware
/// variant so DNS cannot outlive the batch budget.
#[allow(dead_code)]
pub async fn ssrf_check(parsed: &Url) -> Result<(), String> {
    ssrf_check_with_deadline(parsed, None).await
}

pub(crate) async fn ssrf_check_with_deadline(
    parsed: &Url,
    deadline: Option<Instant>,
) -> Result<(), String> {
    resolve_validated_target(parsed, deadline).await.map(|_| ())
}

static PINNED_CLIENTS: OnceLock<Mutex<HashMap<(String, IpAddr), reqwest::Client>>> = OnceLock::new();

/// Return a client whose DNS is pinned to the address that was validated.
/// Clients are cached per (host, address) so a page fetch does not rebuild the
/// TLS stack for every redirect or retry.
pub(crate) fn client_for_target(_parsed: &Url, target: &ValidatedTarget) -> reqwest::Client {
    let Some(host) = target.host.as_ref() else {
        return FETCH_CLIENT.clone();
    };
    let cache = PINNED_CLIENTS.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (host.clone(), target.addr);
    if let Some(client) = cache.lock().ok().and_then(|map| map.get(&key).cloned()) {
        return client;
    }
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        // Redirects are validated one hop at a time by the caller.
        .redirect(reqwest::redirect::Policy::none())
        // A client-wide backstop in addition to each request's own timeout.
        .timeout(Duration::from_secs(35))
        .resolve(host, SocketAddr::new(target.addr, 0))
        .build();
    match client {
        Ok(client) => {
            if let Ok(mut map) = cache.lock() {
                map.insert(key, client.clone());
            }
            client
        }
        Err(_) => FETCH_CLIENT.clone(),
    }
}

/// Validate, pin DNS, send and stream a bounded body for auxiliary fetches
/// (YouTube and Qwen) that previously bypassed SSRF checks and body caps.
/// `customize` adds per-endpoint headers; the deadline covers DNS, connect,
/// response headers and the entire body read.
pub(crate) async fn fetch_validated_body<F>(
    url: &Url,
    deadline: Option<Instant>,
    timeout: Duration,
    method: reqwest::Method,
    customize: F,
) -> Result<Vec<u8>, FetchIoError>
where
    F: FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder + Send,
{
    let target = resolve_validated_target(url, deadline)
        .await
        .map_err(|reason| {
            let status = if reason.contains("budget") || reason.contains("timed out") {
                "timeout"
            } else {
                "ssrf_blocked"
            };
            FetchIoError::new(status, reason)
        })?;
    let client = client_for_target(url, &target);

    let effective = deadline_remaining(deadline)
        .map(|remaining| remaining.min(timeout))
        .unwrap_or(timeout);
    if effective.is_zero() {
        return Err(FetchIoError::new("timeout", "Fetch time budget exhausted"));
    }

    let mut response = match tokio::time::timeout(
        effective,
        customize(client.request(method, url.clone()).timeout(effective)).send(),
    )
    .await
    {
        Ok(Ok(response)) => response,
        Ok(Err(error)) => {
            let status = if error.is_timeout() { "timeout" } else { "network" };
            return Err(FetchIoError::new(
                status,
                format!("Request failed: {error}"),
            ));
        }
        Err(_) => {
            return Err(FetchIoError::new(
                "timeout",
                "Request timed out",
            ))
        }
    };

    if !response.status().is_success() {
        return Err(FetchIoError::new(
            "http",
            format!("HTTP {}", response.status().as_u16()),
        ));
    }

    read_body_capped(&mut response, MAX_BODY_BYTES, deadline).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(url: &str) -> Result<UrlTarget, String> {
        inspect_url_target(&Url::parse(url).expect("valid URL"))
    }

    #[test]
    fn rejects_loopback_and_private_ipv4() {
        assert!(target("http://127.0.0.1/x").is_err());
        assert!(target("http://10.0.0.5/x").is_err());
        assert!(target("http://192.168.1.1/x").is_err());
        assert!(target("http://169.254.1.1/x").is_err());
        assert!(target("http://100.64.0.1/x").is_err());
        assert!(target("http://0.0.0.0/x").is_err());
        assert!(target("http://255.255.255.255/x").is_err());
    }

    #[test]
    fn allows_public_ipv4() {
        assert!(matches!(
            target("http://93.184.216.34/x"),
            Ok(UrlTarget::Literal(IpAddr::V4(_)))
        ));
    }

    #[test]
    fn rejects_ipv6_loopback_private_and_mapped_ipv4() {
        assert!(target("http://[::1]/x").is_err());
        assert!(target("http://[fd00::1]/x").is_err());
        assert!(target("http://[fe80::1]/x").is_err());
        // These are bracketed IPv6 literals: host_str() cannot parse them as
        // IpAddr, which is why the check must go through url::Host.
        assert!(target("http://[::ffff:127.0.0.1]/x").is_err());
        assert!(target("http://[::ffff:10.0.0.1]/x").is_err());
        assert!(target("http://[::7f00:1]/x").is_err());
        assert!(target("http://[2002:7f00:1::]/x").is_err());
        assert!(target("http://[2001:0:80ff:fffe::]/x").is_err());
        assert!(target("http://[64:ff9b::7f00:1]/x").is_err());
    }

    #[test]
    fn allows_public_ipv6_literal() {
        assert!(matches!(
            target("https://[2606:4700:4700::1111]/x"),
            Ok(UrlTarget::Literal(IpAddr::V6(_)))
        ));
    }

    #[test]
    fn rejects_local_hostnames() {
        assert!(target("http://localhost/x").is_err());
        assert!(target("http://api.localhost:8080/x").is_err());
        assert!(target("http://printer.local/x").is_err());
        assert!(target("http://box.internal/x").is_err());
    }

    #[test]
    fn rejects_non_http_schemes() {
        assert!(target("file:///etc/passwd").is_err());
        assert!(target("ftp://example.com/file").is_err());
        assert!(target("data:text/plain,hello").is_err());
        assert!(target("javascript:alert(1)").is_err());
    }

    #[test]
    fn extracts_dns_target_for_public_domains() {
        match target("https://Example.COM.:8443/path") {
            Ok(UrlTarget::Dns(dns)) => {
                assert_eq!(dns.host, "example.com.");
                assert_eq!(dns.lookup_host, "example.com");
                assert_eq!(dns.port, 8443);
            }
            other => panic!("expected DNS target, got {other:?}"),
        }
        match target("http://example.com/path") {
            Ok(UrlTarget::Dns(dns)) => assert_eq!(dns.port, 80),
            other => panic!("expected DNS target, got {other:?}"),
        }
    }
}
