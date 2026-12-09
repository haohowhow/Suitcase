use std::path::PathBuf;

use tauri::State;

use super::CommandResult;
use crate::{
    AppState,
    error::{AppError, CommandError},
    file_ops::{LocalDownloadPath, RemoteName, local_path_key, safe_suggested_file_name},
    local_access::LocalFileSelection,
    settings::DownloadConflictStrategy,
};

#[tauri::command]
pub async fn prepare_download_location(
    state: State<'_, AppState>,
    suggested_name: String,
    download_directory: String,
    conflict_strategy: Option<DownloadConflictStrategy>,
) -> CommandResult<LocalFileSelection> {
    let name = RemoteName::parse(suggested_name).map_err(CommandError::from)?;
    let parent = PathBuf::from(download_directory);
    let target = download_target(&state, &name, parent, conflict_strategy).await?;
    state
        .local_access
        .grant_download(target.as_path().to_path_buf())
        .map_err(Into::into)
}

pub(crate) async fn download_target(
    state: &AppState,
    name: &RemoteName,
    parent: PathBuf,
    conflict_strategy: Option<DownloadConflictStrategy>,
) -> Result<LocalDownloadPath, AppError> {
    let strategy =
        conflict_strategy.unwrap_or(state.settings.download_behavior().await.conflict_strategy);
    // Names that running or paused downloads, or grants not used yet, will publish
    // count as taken: two downloads of the same file must not share a target.
    let mut reserved = state.transfer_checkpoints.reserved_download_targets().await;
    reserved.extend(state.local_access.pending_download_targets());
    let preferred = parent.join(safe_suggested_file_name(name));
    let exists = reserved.contains(&local_path_key(&preferred))
        || tokio::fs::try_exists(&preferred).await.unwrap_or(false);
    if exists && strategy != DownloadConflictStrategy::Rename {
        return Err(AppError::Conflict);
    }
    LocalDownloadPath::from_parent_avoiding(parent, name, &reserved).await
}
