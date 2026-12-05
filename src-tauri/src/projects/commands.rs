use crate::projects::db::{self as project_db, ProjectDbState};
use crate::shared::db_utils::run_db_command;
use tauri::State;

#[tauri::command]
pub async fn create_project(
    input: String,
    state: State<'_, ProjectDbState>,
) -> Result<project_db::ProjectRow, String> {
    run_db_command(state.inner(), "project", move |conn| {
        project_db::create_project(conn, input)
    })
    .await
}

#[tauri::command]
pub async fn update_project(
    input: String,
    state: State<'_, ProjectDbState>,
) -> Result<project_db::ProjectRow, String> {
    run_db_command(state.inner(), "project", move |conn| {
        project_db::update_project(conn, input)
    })
    .await
}

#[tauri::command]
pub async fn list_projects(
    status: Option<String>,
    state: State<'_, ProjectDbState>,
) -> Result<Vec<project_db::ProjectRow>, String> {
    run_db_command(state.inner(), "project", move |conn| {
        project_db::list_projects(conn, status)
    })
    .await
}

/// Deletes an ordinary (unlocked) project. Lock-enabled projects must go
/// through `delete_locked_project`, which destroys the vault instead of
/// detaching protected conversations into ordinary chat scope.
#[tauri::command]
pub async fn delete_project(id: String, state: State<'_, ProjectDbState>) -> Result<(), String> {
    run_db_command(state.inner(), "project", move |conn| {
        let existing = project_db::try_get_project(conn, &id)?;
        if let Some(row) = existing {
            if row.is_lock_enabled() {
                return Err(
                    "This project is password-locked. Delete it from the project menu, which destroys its encrypted vault."
                        .to_string(),
                );
            }
        }
        project_db::delete_project(conn, id)
    })
    .await
}
