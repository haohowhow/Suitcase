use std::{collections::HashSet, path::PathBuf};

use tauri::{AppHandle, DragDropEvent, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

use crate::{
    AppState,
    error::{AppError, CommandError},
    file_ops::{MountId, RemoteName, RemotePath, upload_metadata},
    local_access::LocalFileSelection,
    transfer::{self, TransferResult},
};

type CommandResult<T> = Result<T, CommandError>;

#[tauri::command]
pub async fn select_upload_items(
    app: AppHandle,
    state: State<'_, AppState>,
    directories: bool,
) -> CommandResult<Vec<LocalFileSelection>> {
    let generation = state.local_access.generation();
    transfer::current_owner(&state.api).await?;
    let dialog = app.dialog().file();
    let paths = if directories {
        dialog.blocking_pick_folders()
    } else {
        dialog.blocking_pick_files()
    };
    let Some(paths) = paths else {
        return Ok(Vec::new());
    };
    let paths = paths
        .into_iter()
        .map(|path| path.into_path().map_err(|_| AppError::Dialog))
        .collect::<Result<Vec<_>, _>>()?;
    validate_selections(&state, paths, generation)
        .await
        .map_err(Into::into)
}

async fn validate_selections(
    state: &AppState,
    paths: Vec<PathBuf>,
    generation: u64,
) -> Result<Vec<LocalFileSelection>, AppError> {
    transfer::current_owner(&state.api).await?;
    let mut seen = HashSet::new();
    let mut selected = Vec::new();
    for path in paths {
        if !seen.insert(crate::file_ops::local_path_key(&path)) {
            continue;
        }
        let metadata = upload_metadata(&path).await?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(AppError::InvalidInput("local file name"))?;
        RemoteName::parse(name.to_owned())?;
        selected.push((path, metadata.is_dir()));
    }
    state.local_access.grant_upload_batch(selected, generation)
}

pub fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event else {
        return;
    };
    let paths = paths.clone();
    let app = window.app_handle().clone();
    let generation = app.state::<AppState>().local_access.generation();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let selection = validate_selections(&state, paths, generation).await;
        if state.local_access.generation() == generation {
            let _ = app.emit_to(
                "main",
                "koofr://upload-drop",
                &selection.map_err(CommandError::from),
            );
        }
    });
}

#[tauri::command]
pub fn discard_upload_selection(state: State<'_, AppState>, grant_ids: Vec<String>) {
    state.local_access.discard_upload_batch(&grant_ids);
}

#[tauri::command]
pub async fn upload_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    mount_id: String,
    remote_directory: String,
    local_path_grant: String,
) -> CommandResult<TransferResult> {
    let mount_id = MountId::parse(mount_id)?;
    let directory = RemotePath::parse(remote_directory)?;
    let local_path = state.local_access.take_upload_folder(&local_path_grant)?;
    let result = transfer::upload_folder(
        &app,
        &state,
        &transfer_id,
        &mount_id,
        &directory,
        local_path,
    )
    .await;
    let _ = state.cache.clear().await;
    result.map_err(Into::into)
}
