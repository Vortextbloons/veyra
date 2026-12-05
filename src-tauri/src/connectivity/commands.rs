use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;

use tauri::Manager;

use crate::web_search::engine::SearchEngineState;

/// The frontend mirrors its connectivity preference here on every change.
/// Probes stay available by default so Auto mode can discover reachability;
/// web commands start denied until the frontend confirms an online state.
static PREFERENCE_OFFLINE: AtomicBool = AtomicBool::new(false);
static NETWORK_ALLOWED: AtomicBool = AtomicBool::new(false);

static PROBE_CLIENT: LazyLock<Result<reqwest::Client, String>> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .user_agent("Veyra/0.1")
        .build()
        .map_err(|e| format!("Failed to build connectivity probe HTTP client: {e}"))
});

/// Endpoints used to detect general internet reachability. Tried in order;
/// the first successful 2xx response counts as online.
const PROBE_URLS: &[&str] = &[
    "https://1.1.1.1/cdn-cgi/trace",
    "https://www.google.com/generate_204",
    "http://connectivitycheck.gstatic.com/generate_204",
];

pub(crate) fn preference_is_offline() -> bool {
    PREFERENCE_OFFLINE.load(Ordering::Acquire)
}

pub(crate) fn network_access_allowed() -> bool {
    NETWORK_ALLOWED.load(Ordering::Acquire)
}

fn network_allowed_for(preference: &str, effective: &str) -> bool {
    // An explicit Online preference is authoritative even if a stale probe
    // result has not caught up yet; Auto follows the resolved state.
    preference == "online" || (preference != "offline" && effective == "online")
}

#[cfg(test)]
fn probe_allowed_for(preference: &str) -> bool {
    preference != "offline"
}

fn validate_preference(value: &str) -> Result<&'static str, String> {
    match value {
        "auto" => Ok("auto"),
        "online" => Ok("online"),
        "offline" => Ok("offline"),
        _ => Err(format!("invalid connectivity preference: {value}")),
    }
}

fn validate_effective(value: &str) -> Result<&'static str, String> {
    match value {
        "online" => Ok("online"),
        "offline" => Ok("offline"),
        _ => Err(format!("invalid effective connectivity: {value}")),
    }
}

/// Called by web-search and page-fetch commands before any socket is opened.
/// Unknown state (before the first frontend sync) fails closed.
pub fn ensure_network_access() -> Result<(), String> {
    if network_access_allowed() {
        Ok(())
    } else {
        Err("Web search is unavailable in Offline mode.".to_string())
    }
}

/// The frontend pushes both its raw preference and the resolved state so Rust
/// applies the same Offline kill-switch as the UI.
#[tauri::command]
pub fn set_connectivity_state(
    app: tauri::AppHandle,
    preference: String,
    effective: String,
) -> Result<(), String> {
    let preference = validate_preference(preference.trim())?;
    let effective = validate_effective(effective.trim())?;

    PREFERENCE_OFFLINE.store(preference == "offline", Ordering::Release);
    let allowed = network_allowed_for(preference, effective);
    let was_allowed = NETWORK_ALLOWED.swap(allowed, Ordering::AcqRel);

    // Deferred prewarm: only start the local search process once internet
    // features are actually enabled, never during an offline startup.
    if allowed && !was_allowed {
        if let Some(engine) = app.try_state::<SearchEngineState>() {
            engine.spawn_prewarm();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn probe_internet_connectivity() -> Result<bool, String> {
    if preference_is_offline() {
        return Ok(false);
    }

    let client = PROBE_CLIENT.as_ref().map_err(Clone::clone)?;
    for url in PROBE_URLS {
        let Ok(response) = client.get(*url).send().await else {
            continue;
        };
        if response.status().is_success() {
            return Ok(true);
        }
    }

    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_preference_blocks_network_and_probes() {
        assert!(!network_allowed_for("offline", "online"));
        assert!(!network_allowed_for("offline", "offline"));
        assert!(!probe_allowed_for("offline"));
    }

    #[test]
    fn auto_requires_a_reachable_network() {
        assert!(network_allowed_for("auto", "online"));
        assert!(!network_allowed_for("auto", "offline"));
        assert!(probe_allowed_for("auto"));
    }

    #[test]
    fn explicit_online_allows_network() {
        assert!(network_allowed_for("online", "offline"));
        assert!(probe_allowed_for("online"));
    }

    #[test]
    fn rejects_unknown_states_instead_of_widening_access() {
        assert!(validate_preference("Auto").is_err());
        assert!(validate_preference("").is_err());
        assert!(validate_effective("maybe").is_err());
    }
}
