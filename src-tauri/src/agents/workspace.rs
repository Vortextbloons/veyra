use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    name: String,
    directory: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceListing {
    entries: Vec<WorkspaceEntry>,
    content: Option<String>,
    truncated: bool,
}

/// Canonicalize both sides of a relative path and reject anything escaping
/// the root, so symlinks cannot expose locations outside the workspace.
fn resolve_inside(
    root: &Path,
    relative_path: &str,
    root_error: &str,
    target_error: &str,
    escape_error: &str,
) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(|_| root_error.to_string())?;
    let target = root
        .join(relative_path)
        .canonicalize()
        .map_err(|_| target_error.to_string())?;
    if !target.starts_with(&root) {
        return Err(escape_error.to_string());
    }
    Ok(target)
}

fn inspect(root: &Path, relative_path: &str) -> Result<WorkspaceListing, String> {
    let target = resolve_inside(
        root,
        relative_path,
        "Project folder is unavailable",
        "Path is unavailable",
        "Path must stay inside the project",
    )?;
    if target.is_dir() {
        let mut entries = Vec::new();
        let mut truncated = false;
        for item in std::fs::read_dir(target).map_err(|error| error.to_string())? {
            let item = item.map_err(|error| error.to_string())?;
            // Do not traverse links or expose their targets outside this workspace.
            let kind = item.file_type().map_err(|error| error.to_string())?;
            if kind.is_symlink() {
                continue;
            }
            if entries.len() == 300 {
                truncated = true;
                break;
            }
            entries.push(WorkspaceEntry {
                name: item.file_name().to_string_lossy().into_owned(),
                directory: kind.is_dir(),
            });
        }
        entries.sort_by(|a, b| {
            b.directory
                .cmp(&a.directory)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(WorkspaceListing {
            entries,
            content: None,
            truncated,
        })
    } else {
        if !target.is_file() {
            return Err("Only regular files can be previewed".into());
        }
        use std::io::Read;
        let file = std::fs::File::open(target).map_err(|error| error.to_string())?;
        let mut bytes = Vec::new();
        file.take(65_537)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        let truncated = bytes.len() > 65_536;
        bytes.truncate(65_536);
        if bytes.contains(&0) {
            return Err("Binary files cannot be previewed".into());
        }
        let content = String::from_utf8_lossy(&bytes).into_owned();
        Ok(WorkspaceListing {
            entries: Vec::new(),
            content: Some(content),
            truncated,
        })
    }
}

#[tauri::command]
pub async fn inspect_agent_workspace(
    project_path: String,
    relative_path: String,
) -> Result<WorkspaceListing, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = super::sessions::resolve_workspace_path(project_path.trim())?;
        inspect(&root, &relative_path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn inspect_project_resource(root_path: String, relative_path: String) -> Result<WorkspaceListing, String> {
    tauri::async_runtime::spawn_blocking(move || inspect(Path::new(&root_path), &relative_path))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_project_resource(root_path: String, relative_path: String) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = resolve_inside(
            Path::new(&root_path),
            &relative_path,
            "Resource is unavailable",
            "File is unavailable",
            "File must be inside the attached resource",
        )?;
        if !target.is_file() {
            return Err("File must be inside the attached resource".to_string());
        }
        let file = std::fs::File::open(target).map_err(|error| error.to_string())?;
        use std::io::Read;
        let mut bytes = Vec::new();
        file.take(30 * 1024 * 1024 + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
        if bytes.len() > 30 * 1024 * 1024 { return Err("File must be under 30 MB".into()); }
        Ok(bytes)
    }).await.map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_paths_outside_project() {
        let root = std::env::temp_dir().join(format!("veyra-inspect-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        assert!(inspect(&root, "..")
            .unwrap_err()
            .contains("inside the project"));
        std::fs::write(root.join("source.txt"), "line one\nline two").unwrap();
        assert_eq!(
            inspect(&root, "source.txt").unwrap().content.as_deref(),
            Some("line one\nline two")
        );
        std::fs::write(root.join("binary.bin"), [0, 1, 2]).unwrap();
        assert!(inspect(&root, "binary.bin").unwrap_err().contains("Binary"));
        std::fs::write(root.join("large.txt"), vec![b'x'; 70_000]).unwrap();
        let preview = inspect(&root, "large.txt").unwrap();
        assert!(preview.truncated);
        assert_eq!(preview.content.unwrap().len(), 65_536);
        for name in ["source.txt", "binary.bin", "large.txt"] {
            std::fs::remove_file(root.join(name)).unwrap();
        }
        std::fs::remove_dir(root).unwrap();
    }
}
