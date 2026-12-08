use serde::Deserialize;
use tauri::State;

use super::CommandResult;
use crate::{
    AppState,
    error::{AppError, CommandError},
    file_ops::{MountId, RemoteName, RemotePath},
    koofr_api::{FileInfo, LocatedFile, Mount, SearchPage, TrashList},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashRestoreTarget {
    mount_id: String,
    path: String,
}

#[tauri::command]
pub async fn list_mounts(state: State<'_, AppState>, refresh: bool) -> CommandResult<Vec<Mount>> {
    let (mode, ttl) = state.settings.cache_policy().await;
    if !refresh && let Some(cached) = state.cache.get("mounts", mode, ttl).await {
        return Ok(cached);
    }
    let mounts = state.api.list_mounts().await.map_err(CommandError::from)?;
    let _ = state.cache.put("mounts".to_owned(), &mounts, mode).await;
    Ok(mounts)
}

#[tauri::command]
pub async fn list_files(
    state: State<'_, AppState>,
    mount_id: String,
    path: String,
    refresh: bool,
) -> CommandResult<Vec<FileInfo>> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    let path = RemotePath::parse(path).map_err(CommandError::from)?;
    let cache_key = format!("files:{}:{}", mount_id.as_str(), path.as_str());
    let (mode, ttl) = state.settings.cache_policy().await;
    if !refresh && let Some(cached) = state.cache.get(&cache_key, mode, ttl).await {
        state
            .logger
            .debug("cache", "directory_cache_hit", None, serde_json::Map::new());
        return Ok(cached);
    }
    let files = state
        .api
        .list_files(&mount_id, &path)
        .await
        .map_err(CommandError::from)?;
    let _ = state.cache.put(cache_key, &files, mode).await;
    Ok(files)
}

#[tauri::command]
pub async fn search_files(
    state: State<'_, AppState>,
    query: String,
    mount_id: Option<String>,
    folder: Option<String>,
    offset: u32,
) -> CommandResult<SearchPage> {
    let mount = mount_id.map(MountId::parse).transpose()?;
    let folder = folder.map(RemotePath::parse).transpose()?;
    if folder.is_some() && mount.is_none() {
        return Err(AppError::InvalidInput("search folder requires a mount").into());
    }
    state
        .api
        .search_files(&query, mount.as_ref(), folder.as_ref(), offset)
        .await
        .map_err(Into::into)
}

#[tauri::command]
pub async fn list_recent(
    state: State<'_, AppState>,
    refresh: bool,
) -> CommandResult<Vec<LocatedFile>> {
    let (mode, ttl) = state.settings.cache_policy().await;
    if !refresh && let Some(cached) = state.cache.get("recent", mode, ttl).await {
        return Ok(cached);
    }
    let files = state.api.list_recent().await.map_err(CommandError::from)?;
    let _ = state.cache.put("recent".to_owned(), &files, mode).await;
    Ok(files)
}

#[tauri::command]
pub async fn list_shared(
    state: State<'_, AppState>,
    refresh: bool,
) -> CommandResult<Vec<LocatedFile>> {
    let (mode, ttl) = state.settings.cache_policy().await;
    if !refresh && let Some(cached) = state.cache.get("shared", mode, ttl).await {
        return Ok(cached);
    }
    let files = state.api.list_shared().await.map_err(CommandError::from)?;
    let _ = state.cache.put("shared".to_owned(), &files, mode).await;
    Ok(files)
}

#[tauri::command]
pub async fn list_trash(state: State<'_, AppState>, refresh: bool) -> CommandResult<TrashList> {
    let (mode, ttl) = state.settings.cache_policy().await;
    if !refresh && let Some(cached) = state.cache.get("trash", mode, ttl).await {
        return Ok(cached);
    }
    let trash = state.api.list_trash().await.map_err(CommandError::from)?;
    let _ = state.cache.put("trash".to_owned(), &trash, mode).await;
    Ok(trash)
}

#[tauri::command]
pub async fn restore_trash(
    state: State<'_, AppState>,
    files: Vec<TrashRestoreTarget>,
) -> CommandResult<()> {
    let files = files
        .into_iter()
        .map(|file| {
            let mount_id = MountId::parse(file.mount_id)?;
            let path = RemotePath::parse(file.path)?;
            path.require_non_root()?;
            Ok((mount_id, path))
        })
        .collect::<Result<Vec<_>, AppError>>()
        .map_err(CommandError::from)?;
    state
        .api
        .restore_trash(&files)
        .await
        .map_err(CommandError::from)?;
    let _ = state.cache.clear().await;
    Ok(())
}

#[tauri::command]
pub async fn empty_trash(state: State<'_, AppState>, confirmation: String) -> CommandResult<()> {
    if confirmation != "永久删除" {
        return Err(CommandError::from(AppError::InvalidInput("confirmation")));
    }
    state.api.empty_trash().await.map_err(CommandError::from)?;
    let _ = state.cache.clear().await;
    Ok(())
}

#[tauri::command]
pub async fn create_folder(
    state: State<'_, AppState>,
    mount_id: String,
    parent_path: String,
    name: String,
) -> CommandResult<()> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    let parent = RemotePath::parse(parent_path).map_err(CommandError::from)?;
    let name = RemoteName::parse(name).map_err(CommandError::from)?;
    state
        .api
        .create_folder(&mount_id, &parent, &name)
        .await
        .map_err(CommandError::from)?;
    let _ = state.cache.clear().await;
    Ok(())
}

#[tauri::command]
pub async fn rename_entry(
    state: State<'_, AppState>,
    mount_id: String,
    path: String,
    new_name: String,
) -> CommandResult<()> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    let path = RemotePath::parse(path).map_err(CommandError::from)?;
    path.require_non_root().map_err(CommandError::from)?;
    let destination = path
        .parent()
        .and_then(|parent| parent.join(&RemoteName::parse(new_name)?))
        .map_err(CommandError::from)?;
    state
        .api
        .move_to(&mount_id, &path, &mount_id, &destination)
        .await
        .map_err(CommandError::from)?;
    let _ = state.cache.clear().await;
    Ok(())
}

#[tauri::command]
pub async fn move_entry(
    state: State<'_, AppState>,
    mount_id: String,
    path: String,
    destination_mount_id: String,
    destination_directory: String,
) -> CommandResult<()> {
    relocate_entry(
        &state,
        true,
        mount_id,
        path,
        destination_mount_id,
        destination_directory,
    )
    .await
}

#[tauri::command]
pub async fn copy_entry(
    state: State<'_, AppState>,
    mount_id: String,
    path: String,
    destination_mount_id: String,
    destination_directory: String,
) -> CommandResult<()> {
    relocate_entry(
        &state,
        false,
        mount_id,
        path,
        destination_mount_id,
        destination_directory,
    )
    .await
}

async fn relocate_entry(
    state: &State<'_, AppState>,
    is_move: bool,
    mount_id: String,
    path: String,
    destination_mount_id: String,
    destination_directory: String,
) -> CommandResult<()> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    let path = RemotePath::parse(path).map_err(CommandError::from)?;
    path.require_non_root().map_err(CommandError::from)?;
    let destination_mount_id = MountId::parse(destination_mount_id).map_err(CommandError::from)?;
    let destination_directory =
        RemotePath::parse(destination_directory).map_err(CommandError::from)?;
    let name = RemoteName::parse(path.file_name()?.to_owned()).map_err(CommandError::from)?;
    let destination = destination_directory
        .join(&name)
        .map_err(CommandError::from)?;
    if mount_id.as_str() == destination_mount_id.as_str()
        && (destination.as_str() == path.as_str()
            || destination
                .as_str()
                .strip_prefix(path.as_str())
                .is_some_and(|suffix| suffix.starts_with('/')))
    {
        return Err(AppError::Conflict.into());
    }
    let result = if is_move {
        state
            .api
            .move_to(&mount_id, &path, &destination_mount_id, &destination)
            .await
    } else {
        state
            .api
            .copy_to(&mount_id, &path, &destination_mount_id, &destination)
            .await
    };
    result.map_err(CommandError::from)?;
    let _ = state.cache.clear().await;
    Ok(())
}

#[tauri::command]
pub async fn delete_entry(
    state: State<'_, AppState>,
    mount_id: String,
    path: String,
) -> CommandResult<()> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    let path = RemotePath::parse(path).map_err(CommandError::from)?;
    path.require_non_root().map_err(CommandError::from)?;
    state
        .api
        .delete(&mount_id, &path)
        .await
        .map_err(CommandError::from)?;
    let _ = state.cache.clear().await;
    Ok(())
}
