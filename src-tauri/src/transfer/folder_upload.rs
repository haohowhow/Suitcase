use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

use crate::{
    AppState,
    error::AppError,
    file_ops::{LocalUploadPath, MountId, RemoteName, RemotePath, upload_metadata},
};

use super::{
    IntegrityStatus, NetworkRetryPolicy, NetworkRetryRequest, TransferDirection, TransferResult,
    TransferState, emit_progress, emit_terminal, should_retry_network,
    upload::{UploadMeter, upload_item},
    wait_for_network_retry,
};

struct UploadEntry {
    local_path: PathBuf,
    parent: RemotePath,
    name: RemoteName,
    size: Option<u64>,
}

async fn plan_upload(
    local_path: PathBuf,
    destination: &RemotePath,
    cancel: &CancellationToken,
) -> Result<(Vec<UploadEntry>, u64), AppError> {
    if !upload_metadata(&local_path).await?.is_dir() {
        return Err(AppError::InvalidInput("local upload directory"));
    }
    let mut pending = vec![(local_path, destination.clone())];
    let mut entries = Vec::new();
    let mut total = 0_u64;
    while let Some((local_path, parent)) = pending.pop() {
        if cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        let metadata = upload_metadata(&local_path).await?;
        let name = upload_name(&local_path)?;
        let remote_path = parent.join(&name)?;
        let size = if metadata.is_dir() {
            let mut children = tokio::fs::read_dir(&local_path).await?;
            while let Some(child) = children.next_entry().await? {
                if cancel.is_cancelled() {
                    return Err(AppError::Cancelled);
                }
                pending.push((child.path(), remote_path.clone()));
            }
            None
        } else {
            total = total
                .checked_add(metadata.len())
                .ok_or(AppError::InvalidInput("upload size"))?;
            Some(metadata.len())
        };
        entries.push(UploadEntry {
            local_path,
            parent,
            name,
            size,
        });
    }
    Ok((entries, total))
}

fn upload_name(path: &Path) -> Result<RemoteName, AppError> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(AppError::InvalidInput("local file name"))?;
    RemoteName::parse(name.to_owned())
}

pub async fn upload_folder(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    mount: &MountId,
    destination: &RemotePath,
    local_path: PathBuf,
) -> Result<TransferResult, AppError> {
    let owner = super::current_owner(&state.api).await?;
    let registration = state.transfers.register_scoped(id)?;
    let cancel = registration.token();
    let direction = TransferDirection::Upload;
    emit_progress(app, id, direction, TransferState::Queued, 0, None);
    let mut completed = 0;
    let progress = Arc::new(AtomicU64::new(0));
    let result = async {
        let _permit = state.transfers.acquire(direction, cancel).await?;
        if super::current_owner(&state.api).await? != owner {
            return Err(AppError::NotAuthenticated);
        }
        emit_progress(app, id, direction, TransferState::Running, 0, None);
        let (entries, total) = plan_upload(local_path, destination, cancel).await?;
        let policy = NetworkRetryPolicy::from(state.settings.network_retry_settings().await);
        emit_progress(app, id, direction, TransferState::Running, 0, Some(total));
        for entry in entries {
            progress.store(0, Ordering::Relaxed);
            if cancel.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let Some(size) = entry.size else {
                if !upload_metadata(&entry.local_path).await?.is_dir() {
                    return Err(AppError::InvalidInput("local upload directory changed"));
                }
                tokio::select! {
                    biased;
                    () = cancel.cancelled() => return Err(AppError::Cancelled),
                    result = state.api.create_folder(mount, &entry.parent, &entry.name) => result?,
                }
                continue;
            };
            let path = LocalUploadPath::from_selected(entry.local_path).await?;
            let mut attempts = 0;
            loop {
                progress.store(0, Ordering::Relaxed);
                let sent = upload_item(
                    &state.api,
                    mount,
                    &entry.parent,
                    &path,
                    UploadMeter {
                        app,
                        transfer_id: id,
                        cancel,
                        progress: progress.clone(),
                        completed_bytes: completed,
                        total_bytes: Some(total),
                        expected_size: Some(size),
                    },
                )
                .await;
                if !should_retry_network(&sent, policy, attempts) {
                    let (_, bytes) = sent?;
                    completed = completed.saturating_add(bytes);
                    progress.store(0, Ordering::Relaxed);
                    break;
                }
                attempts = attempts.saturating_add(1);
                wait_for_network_retry(NetworkRetryRequest {
                    app,
                    cancel,
                    transfer_id: id,
                    direction,
                    retry_attempt: attempts,
                    bytes_transferred: completed.saturating_add(progress.load(Ordering::Relaxed)),
                    total_bytes: Some(total),
                    split_progress: None,
                    policy,
                })
                .await?;
            }
        }
        Ok(TransferResult {
            transfer_id: id.to_owned(),
            bytes_transferred: completed,
            file: None,
            integrity_status: IntegrityStatus::NotRequested,
            local_path: None,
        })
    }
    .await;
    registration.finish();
    emit_terminal(
        app,
        id,
        direction,
        completed.saturating_add(progress.load(Ordering::Relaxed)),
        &result,
    );
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn plans_nested_and_empty_folders_before_uploading() {
        let root = std::env::temp_dir().join(format!("suitcase-upload-{}", uuid::Uuid::new_v4()));
        let local = root.join("报告");
        tokio::fs::create_dir_all(local.join("nested/empty"))
            .await
            .expect("create local tree");
        tokio::fs::write(local.join("nested/hello.txt"), b"hello")
            .await
            .expect("write local file");
        let destination = RemotePath::parse("/existing".to_owned()).expect("destination");
        let cancel = CancellationToken::new();
        let result = plan_upload(local.clone(), &destination, &cancel).await;
        cancel.cancel();
        let cancelled = plan_upload(local, &destination, &cancel).await;
        tokio::fs::remove_dir_all(root)
            .await
            .expect("remove local tree");
        let (entries, total) = result.expect("plan upload");
        assert_eq!(total, 5);
        let paths = entries
            .into_iter()
            .map(|entry| {
                (
                    entry.parent.join(&entry.name).expect("remote path"),
                    entry.size,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(paths[0].0.as_str(), "/existing/报告");
        assert_eq!(paths[1].0.as_str(), "/existing/报告/nested");
        assert!(
            paths.iter().any(
                |(path, size)| path.as_str() == "/existing/报告/nested/empty" && size.is_none()
            )
        );
        assert!(paths.iter().any(|(path, size)| path.as_str()
            == "/existing/报告/nested/hello.txt"
            && *size == Some(5)));
        assert!(matches!(cancelled, Err(AppError::Cancelled)));
    }
}
