use base64::Engine as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, RunEvent, WindowEvent};

use conversation_storage::{
    SnapshotCandidates, SnapshotStore, MAX_CONVERSATIONS_JSON_BYTES, MAX_MEMORY_JSON_BYTES,
};
use shared::fs_atomic::WriteMode;

/// Ensures the main window is only revealed once per process (avoids stealing
/// focus on Vite HMR remounts during `tauri dev`).
static INITIAL_WINDOW_SHOWN: AtomicBool = AtomicBool::new(false);

fn reveal_main_window(app: &tauri::AppHandle, focus: bool) {
    if INITIAL_WINDOW_SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }

    match app.get_webview_window("main") {
        Some(window) => {
            if let Err(error) = window.show() {
                eprintln!("[veyra] failed to show main window: {error}");
            } else if focus && !cfg!(debug_assertions) {
                let _ = window.set_focus();
            }
        }
        None => {
            eprintln!("[veyra] main webview window not found");
            for (label, _) in app.webview_windows() {
                eprintln!("[veyra] available window: {label}");
            }
            INITIAL_WINDOW_SHOWN.store(false, Ordering::SeqCst);
        }
    }
}

mod agents;
mod artifact_preview;
mod app_update;
mod connectivity;
mod conversation_storage;
mod document_extraction;
mod extensions;
mod file_extraction;
mod projects;
mod shared;
mod vault;
mod web_search;

const CONVERSATIONS_FILE: &str = "conversations.json";
const CONVERSATIONS_BACKUP_FILE: &str = "conversations.json.bak";
const CONVERSATIONS_TEMP_FILE: &str = "conversations.json.tmp";
const CONVERSATIONS_DIR: &str = "conversations";
const CONVERSATION_INDEX_FILE: &str = "index.json";
const CONVERSATION_INDEX_BACKUP_FILE: &str = "index.json.bak";
const CONVERSATION_INDEX_TEMP_FILE: &str = "index.json.tmp";
const CONVERSATION_ITEMS_DIR: &str = "items";
const CONVERSATION_KEY_FILE: &str = "conversation.key";
const MEMORY_FILE: &str = "memory.json";
const MEMORY_BACKUP_FILE: &str = "memory.json.bak";
const MEMORY_TEMP_FILE: &str = "memory.json.tmp";
const KEYRING_SERVICE: &str = "com.veyra.app";
const KEYRING_USER: &str = "conversation-key";
const PROVIDER_KEYRING_PREFIX: &str = "provider:";

fn provider_keyring_user(provider_id: &str) -> Result<String, String> {
    let trimmed = provider_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 100
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("invalid provider id".into());
    }
    Ok(format!("{PROVIDER_KEYRING_PREFIX}{trimmed}"))
}

#[tauri::command]
fn save_provider_credential(provider_id: String, api_key: String) -> Result<(), String> {
    let key = api_key.trim();
    if key.is_empty() || key.len() > 16_384 {
        return Err("invalid API key".into());
    }
    let user = provider_keyring_user(&provider_id)?;
    let entry = keyring::Entry::new(KEYRING_SERVICE, &user).map_err(|error| error.to_string())?;
    entry.set_password(key).map_err(|error| error.to_string())
}

#[tauri::command]
fn load_provider_credential(provider_id: String) -> Result<String, String> {
    let user = provider_keyring_user(&provider_id)?;
    let entry = keyring::Entry::new(KEYRING_SERVICE, &user).map_err(|error| error.to_string())?;
    match entry.get_password() {
        Ok(value) => Ok(value),
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
fn delete_provider_credential(provider_id: String) -> Result<(), String> {
    let user = provider_keyring_user(&provider_id)?;
    let entry = keyring::Entry::new(KEYRING_SERVICE, &user).map_err(|error| error.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

fn app_data_dir_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|error| error.to_string())
}

fn app_data_file_path(app: &tauri::AppHandle, file_name: &str) -> Result<PathBuf, String> {
    Ok(app_data_dir_path(app)?.join(file_name))
}

fn validate_conversation_key(key: &str) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(key.trim())
        .map_err(|_| "conversation key is not valid base64".to_string())?;
    if bytes.len() != 32 {
        return Err("conversation key must contain exactly 32 bytes".into());
    }
    Ok(())
}

fn conversation_snapshot_store(dir: &Path) -> SnapshotStore {
    SnapshotStore::new(
        dir.join(CONVERSATIONS_FILE),
        dir.join(CONVERSATIONS_BACKUP_FILE),
        dir.join(CONVERSATIONS_TEMP_FILE),
        MAX_CONVERSATIONS_JSON_BYTES,
        "conversation",
    )
}

fn index_snapshot_store(dir: &Path) -> SnapshotStore {
    let (primary, backup, temp) = conversation_index_paths(dir);
    SnapshotStore::new(
        primary,
        backup,
        temp,
        MAX_CONVERSATIONS_JSON_BYTES,
        "conversation",
    )
}

fn item_snapshot_store(dir: &Path, id: &str) -> Result<SnapshotStore, String> {
    let (primary, backup, temp) = conversation_item_paths(dir, id)?;
    Ok(SnapshotStore::new(
        primary,
        backup,
        temp,
        MAX_CONVERSATIONS_JSON_BYTES,
        "conversation",
    ))
}

fn memory_snapshot_store(dir: &Path) -> SnapshotStore {
    SnapshotStore::new(
        dir.join(MEMORY_FILE),
        dir.join(MEMORY_BACKUP_FILE),
        dir.join(MEMORY_TEMP_FILE),
        MAX_MEMORY_JSON_BYTES,
        "memory",
    )
}

fn validate_conversation_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 128 {
        return Err("Invalid conversation id".into());
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Conversation id contains invalid characters".into());
    }
    Ok(())
}

fn conversation_index_paths(dir: &std::path::Path) -> (PathBuf, PathBuf, PathBuf) {
    let base = dir.join(CONVERSATIONS_DIR);
    (
        base.join(CONVERSATION_INDEX_FILE),
        base.join(CONVERSATION_INDEX_BACKUP_FILE),
        base.join(CONVERSATION_INDEX_TEMP_FILE),
    )
}

fn conversation_item_paths(
    dir: &std::path::Path,
    id: &str,
) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    validate_conversation_id(id)?;
    let items_dir = dir.join(CONVERSATIONS_DIR).join(CONVERSATION_ITEMS_DIR);
    Ok((
        items_dir.join(format!("{id}.json")),
        items_dir.join(format!("{id}.json.bak")),
        items_dir.join(format!("{id}.json.tmp")),
    ))
}

#[tauri::command]
fn save_conversations(app: tauri::AppHandle, conversations_json: String) -> Result<(), String> {
    let store = conversation_snapshot_store(&app_data_dir_path(&app)?);
    store.validate_json(&conversations_json)?;
    store.save_atomic(&conversations_json, WriteMode::Rotate)
}

#[tauri::command]
fn load_or_create_conversation_key(app: tauri::AppHandle) -> Result<String, String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|error| format!("OS credential vault is unavailable: {error}"))?;

    // One-time migration from releases that stored the key beside the ciphertext.
    // The legacy file was previously authoritative, so migrate it before
    // consulting an older best-effort vault copy.
    let legacy_path = app_data_file_path(&app, CONVERSATION_KEY_FILE)?;
    if legacy_path.exists() {
        let key = fs::read_to_string(&legacy_path)
            .map_err(|error| format!("Could not read the legacy conversation key: {error}"))?;
        let key = key.trim().to_string();
        validate_conversation_key(&key)?;
        entry.set_password(&key).map_err(|error| {
            format!("Could not migrate the conversation key to the OS credential vault: {error}")
        })?;
        fs::remove_file(&legacy_path).map_err(|error| {
            format!(
                "Conversation key was migrated, but the insecure legacy key file could not be removed: {error}"
            )
        })?;
        return Ok(key);
    }

    match entry.get_password() {
        Ok(key) => {
            validate_conversation_key(&key)?;
            return Ok(key);
        }
        Err(keyring::Error::NoEntry) => {}
        Err(error) => {
            return Err(format!(
                "Could not read the conversation key from the OS credential vault: {error}"
            ));
        }
    }

    let mut key_bytes = [0_u8; 32];
    getrandom::fill(&mut key_bytes)
        .map_err(|error| format!("Could not generate a conversation key: {error}"))?;
    let key = base64::engine::general_purpose::STANDARD.encode(key_bytes);
    entry.set_password(&key).map_err(|error| {
        format!("Could not save the conversation key in the OS credential vault: {error}")
    })?;
    Ok(key)
}

#[tauri::command]
fn load_conversation_snapshots(app: tauri::AppHandle) -> Result<SnapshotCandidates, String> {
    Ok(conversation_snapshot_store(&app_data_dir_path(&app)?).load_pair())
}

#[tauri::command]
fn load_conversation_index(app: tauri::AppHandle) -> Result<SnapshotCandidates, String> {
    Ok(index_snapshot_store(&app_data_dir_path(&app)?).load_pair())
}

#[tauri::command]
fn save_conversation_index(app: tauri::AppHandle, index_json: String) -> Result<(), String> {
    let store = index_snapshot_store(&app_data_dir_path(&app)?);
    store.validate_json(&index_json)?;
    store.save_atomic(&index_json, WriteMode::Rotate)
}

#[tauri::command]
fn load_conversation_item(app: tauri::AppHandle, id: String) -> Result<SnapshotCandidates, String> {
    Ok(item_snapshot_store(&app_data_dir_path(&app)?, &id)?.load_pair())
}

#[tauri::command]
fn save_conversation_item(
    app: tauri::AppHandle,
    id: String,
    item_json: String,
) -> Result<(), String> {
    let store = item_snapshot_store(&app_data_dir_path(&app)?, &id)?;
    store.validate_json(&item_json)?;
    store.save_atomic(&item_json, WriteMode::Rotate)
}

#[tauri::command]
fn delete_conversation_item(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let store = item_snapshot_store(&app_data_dir_path(&app)?, &id)?;
    for path in [&store.primary, &store.backup, &store.temp] {
        if path.exists() {
            fs::remove_file(path).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn clear_conversation_items(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app_data_dir_path(&app)?;
    let items_dir = dir.join(CONVERSATIONS_DIR).join(CONVERSATION_ITEMS_DIR);
    if items_dir.exists() {
        for entry in fs::read_dir(&items_dir).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let path = entry.path();
            if path.is_file() {
                fs::remove_file(&path).map_err(|error| error.to_string())?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn mark_legacy_conversations_imported(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app_data_dir_path(&app)?;
    for (from_name, to_name) in [
        (CONVERSATIONS_FILE, "conversations.json.migrated"),
        (CONVERSATIONS_BACKUP_FILE, "conversations.json.bak.migrated"),
    ] {
        let from = dir.join(from_name);
        let to = dir.join(to_name);
        if from.exists() {
            if to.exists() {
                let _ = fs::remove_file(&to);
            }
            fs::rename(&from, &to).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
async fn save_memory_snapshot(
    app: tauri::AppHandle,
    memory_json: String,
    preserve_backup: bool,
    mirror_both: bool,
) -> Result<(), String> {
    if memory_json.len() > MAX_MEMORY_JSON_BYTES {
        return Err("memory payload exceeds the 4 MB limit".into());
    }
    let parsed = serde_json::from_str::<serde_json::Value>(&memory_json)
        .map_err(|error| error.to_string())?;
    let envelope = parsed
        .as_object()
        .ok_or_else(|| "memory payload must be an encrypted snapshot envelope".to_string())?;
    if envelope.get("version").and_then(serde_json::Value::as_u64) != Some(1)
        || envelope
            .get("revision")
            .and_then(serde_json::Value::as_u64)
            .is_none()
        || envelope
            .get("iv")
            .and_then(serde_json::Value::as_str)
            .is_none()
        || envelope
            .get("data")
            .and_then(serde_json::Value::as_str)
            .is_none()
    {
        return Err("memory payload must be an encrypted snapshot envelope".into());
    }
    let dir = app_data_dir_path(&app)?;
    let mode = if mirror_both {
        WriteMode::Mirror
    } else if preserve_backup {
        WriteMode::Replace
    } else {
        WriteMode::Rotate
    };
    tauri::async_runtime::spawn_blocking(move || {
        memory_snapshot_store(&dir).save_atomic(&memory_json, mode)
    })
    .await
    .map_err(|error| format!("memory save task failed: {error}"))?
}

#[tauri::command]
async fn load_memory_snapshots(app: tauri::AppHandle) -> Result<SnapshotCandidates, String> {
    let dir = app_data_dir_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || memory_snapshot_store(&dir).load_pair())
        .await
        .map_err(|error| format!("memory load task failed: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversation_keys_must_be_exactly_32_bytes() {
        let valid = base64::engine::general_purpose::STANDARD.encode([7_u8; 32]);
        let short = base64::engine::general_purpose::STANDARD.encode([7_u8; 16]);
        assert!(validate_conversation_key(&valid).is_ok());
        assert!(validate_conversation_key(&short).is_err());
        assert!(validate_conversation_key("not base64").is_err());
    }
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn app_ready(app: tauri::AppHandle) {
    reveal_main_window(&app, true);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(app_update::UpdateState::default())
        .manage(artifact_preview::ArtifactPreviewState::default())
        .register_uri_scheme_protocol("artifact-preview", |context, request| {
            artifact_preview::serve_preview(&request, context.app_handle())
        })
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            save_conversations,
            load_conversation_snapshots,
            load_conversation_index,
            save_conversation_index,
            load_conversation_item,
            save_conversation_item,
            delete_conversation_item,
            clear_conversation_items,
            mark_legacy_conversations_imported,
            load_or_create_conversation_key,
            save_memory_snapshot,
            load_memory_snapshots,
            save_provider_credential,
            load_provider_credential,
            delete_provider_credential,
            app_ready,
            artifact_preview::register_artifact_preview,
            exit_app,
            app_update::prepare_app_update,
            app_update::install_app_update,
            agents::commands::check_pi_available,
            agents::commands::check_bash_available,
            agents::reasoning::inspect_agent_reasoning,
            agents::reasoning::refresh_agent_models,
            agents::workspace::inspect_agent_workspace,
            agents::workspace::inspect_project_resource,
            agents::workspace::read_project_resource,
            agents::commands::run_pi_agent,
            agents::commands::stop_pi_agent,
            agents::commands::respond_pi_ui,
            agents::commands::steer_pi_agent,
            connectivity::commands::probe_internet_connectivity,
            connectivity::commands::set_connectivity_state,
            web_search::engine::web_search,
            web_search::engine::get_search_engine_status,
            web_search::engine::restart_search_engine,
            web_search::engine::stop_search_engine,
            web_search::engine::get_search_engine_logs,
            web_search::commands::search_arxiv,
            web_search::commands::search_wikipedia,
            web_search::fetch_commands::fetch_and_extract_pages,
            web_search::fetch_commands::clear_web_fetch_cache,
            web_search::fetch_commands::get_web_fetch_cache_stats,
            shared::lm_studio_setup::start_lm_studio_server,
            projects::commands::create_project,
            projects::commands::update_project,
            projects::commands::list_projects,
            projects::commands::delete_project,
            projects::vault_commands::get_project_vault_status,
            projects::vault_commands::list_unlocked_project_vaults,
            projects::vault_commands::enable_project_lock,
            projects::vault_commands::unlock_project,
            projects::vault_commands::lock_project,
            projects::vault_commands::lock_all_projects,
            projects::vault_commands::read_vault_record,
            projects::vault_commands::write_vault_record,
            projects::vault_commands::delete_vault_record,
            projects::vault_commands::list_vault_records,
            projects::vault_commands::change_project_password,
            projects::vault_commands::delete_locked_project,
            projects::vault_commands::export_locked_project,
            file_extraction::commands::extract_file_text,
            extensions::commands::snapshot_skill_directory,
            extensions::commands::snapshot_skill_zip,
            extensions::commands::materialize_pi_skills,
            extensions::commands::export_skill_package,
            extensions::commands::discover_streamable_http_mcp,
            extensions::commands::discover_stdio_mcp,
            extensions::commands::call_streamable_http_mcp,
            extensions::commands::read_streamable_http_mcp_resource,
            extensions::commands::get_streamable_http_mcp_prompt,
            extensions::commands::read_stdio_mcp_resource,
            extensions::commands::get_stdio_mcp_prompt,
            extensions::commands::call_stdio_mcp,
        ])
        .setup(|app| {
            agents::runtime::initialize(app.path().resource_dir()?);
            let project_db_state = projects::db::ProjectDbState::new(app.handle().clone());
            project_db_state.spawn_background_init();
            app.manage(project_db_state);

            // Locked-project vaults live beside the other app data. Keys are
            // only ever held in memory by `VaultManager`, never written here.
            let vault_manager = vault::state::VaultManager::new();
            let vault_root = app_data_file_path(app.handle(), "project-vaults")?;
            vault_manager.set_root(vault_root);
            app.manage(vault_manager);

            let search_engine_state =
                web_search::engine::SearchEngineState::new(app.handle().clone());
            // No startup prewarm: the engine is started on the first real search
            // or when connectivity becomes online, never during an offline boot.
            app.manage(search_engine_state);

            agents::reasoning::start_reasoning_watcher(app.handle().clone());
            // Capability lookups start the worker on demand.

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                let state = window.state::<web_search::engine::SearchEngineState>();
                state.stop_now();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            match event {
                RunEvent::Ready => {
                    // Do not rely on the frontend to reveal the window — if JS fails to
                    // boot or invoke app_ready, the app would stay invisible forever.
                    reveal_main_window(app_handle, false);
                }
                RunEvent::ExitRequested { .. } => {
                    // Drop every unlocked project key before the process exits.
                    if let Some(state) = app_handle.try_state::<vault::state::VaultManager>() {
                        state.lock_all();
                    }
                    agents::commands::stop_all_pi_agents();
                    extensions::commands::clear_idle_mcp_clients();
                    agents::reasoning::stop_reasoning_worker();
                    if let Some(state) =
                        app_handle.try_state::<web_search::engine::SearchEngineState>()
                    {
                        state.stop_now();
                    }
                }
                _ => {}
            }
        });
}
