use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};

use tauri::{AppHandle, Manager};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

use crate::{
    error::AppError,
    file_ops::{LocalDownloadPath, MountId, RemotePath, publish_without_overwrite},
    koofr_api::{FileInfo, KoofrApi, next_body_chunk},
    logging::AppLogger,
};

use super::{
    checkpoint::{DownloadCheckpoint, TransferCheckpoint, TransferCheckpointStore},
    manager::TransferManager,
    model::{
        NetworkRetryPolicy, NetworkRetryRequest, TransferDirection, TransferResult, TransferState,
        emit_progress, emit_terminal, normalize_interruption, should_retry_network,
        wait_for_network_retry,
    },
    part::{open_partial, partial_length, truncate_partial, validate_checkpoint_paths},
    range::{ResponseMode, response_mode},
};

#[allow(clippy::too_many_arguments)]
pub async fn download(
    app: AppHandle,
    api: &KoofrApi,
    manager: &TransferManager,
    checkpoints: &TransferCheckpointStore,
    retry_policy: NetworkRetryPolicy,
    transfer_id: String,
    mount_id: MountId,
    remote_path: RemotePath,
    local_path: LocalDownloadPath,
) -> Result<TransferResult, AppError> {
    let owner_id = account_owner(api).await?;
    let checkpoint = DownloadCheckpoint {
        transfer_id: transfer_id.clone(),
        owner_id,
        mount_id: mount_id.as_str().to_owned(),
        remote_path: remote_path.as_str().to_owned(),
        partial_path: local_path.resumable_temporary_path(&transfer_id)?,
        local_path: local_path.as_path().to_path_buf(),
        // The first registered run refreshes these fields. Keeping network discovery inside the
        // registered transfer makes automatic retry, pause, and cancellation apply immediately.
        expected_size: 0,
        remote_hash: String::new(),
        remote_modified: 0,
        resume_allowed: true,
        retained_at: 0,
    };
    checkpoints
        .insert(TransferCheckpoint::Download(checkpoint.clone()))
        .await?;
    run_download(app, api, manager, checkpoints, retry_policy, checkpoint).await
}

pub async fn resume_download(
    app: AppHandle,
    api: &KoofrApi,
    manager: &TransferManager,
    checkpoints: &TransferCheckpointStore,
    retry_policy: NetworkRetryPolicy,
    transfer_id: String,
) -> Result<TransferResult, AppError> {
    let TransferCheckpoint::Download(checkpoint) = checkpoints.get(&transfer_id).await? else {
        return Err(AppError::InvalidInput("download checkpoint"));
    };
    run_download(app, api, manager, checkpoints, retry_policy, checkpoint).await
}

async fn run_download(
    app: AppHandle,
    api: &KoofrApi,
    manager: &TransferManager,
    checkpoints: &TransferCheckpointStore,
    retry_policy: NetworkRetryPolicy,
    mut checkpoint: DownloadCheckpoint,
) -> Result<TransferResult, AppError> {
    let transfer_id = checkpoint.transfer_id.clone();
    validate_checkpoint_paths(&checkpoint).await?;
    let initial_progress = partial_length(&checkpoint).await?;
    let registration = manager.register_scoped(&transfer_id)?;
    let cancel = registration.token().clone();
    emit_progress(
        &app,
        &transfer_id,
        TransferDirection::Download,
        TransferState::Queued,
        initial_progress,
        Some(checkpoint.expected_size),
    );
    let permit = manager.acquire(TransferDirection::Download, &cancel).await;
    let progress = Arc::new(AtomicU64::new(initial_progress));
    let state = app.state::<crate::AppState>();
    let verify_hash = state
        .settings
        .download_behavior()
        .await
        .verify_hash_after_download;
    let report_running = |bytes, total| {
        emit_progress(
            &app,
            &transfer_id,
            TransferDirection::Download,
            TransferState::Running,
            bytes,
            Some(total),
        );
    };
    let mut retries_completed = 0_u32;
    let started = match permit {
        Ok(permit) => checkpoints.mark_active(&transfer_id).await.map(|()| permit),
        Err(error) => Err(error),
    };
    let result = match started {
        Err(error) => Err(error),
        Ok(_permit) => loop {
            let result = match refresh_remote(api, checkpoints, &mut checkpoint).await {
                Ok(()) => {
                    download_inner(
                        DownloadEffects {
                            manager,
                            logger: &state.logger,
                            report_running: &report_running,
                        },
                        api,
                        &cancel,
                        &checkpoint,
                        progress.clone(),
                        verify_hash,
                    )
                    .await
                }
                Err(error) => Err(error),
            };
            if !should_retry_network(&result, retry_policy, retries_completed) {
                break result;
            }
            retries_completed = retries_completed.saturating_add(1);
            if let Err(error) = wait_for_network_retry(NetworkRetryRequest {
                app: &app,
                cancel: &cancel,
                transfer_id: &transfer_id,
                direction: TransferDirection::Download,
                retry_attempt: retries_completed,
                bytes_transferred: progress.load(Ordering::Relaxed),
                total_bytes: Some(checkpoint.expected_size),
                split_progress: None,
                policy: retry_policy,
            })
            .await
            {
                break Err(error);
            }
        },
    };
    let paused = registration.finish();
    // Bookkeeping failures below must not swallow the terminal event: the file
    // is already published or the partial data is already kept by then.
    let result = match result {
        Ok(result) => {
            let _ = checkpoints.remove(&transfer_id).await;
            if let Some(path) = &result.local_path
                && *path != checkpoint.local_path
            {
                let _ = state.download_history.set_local_path(&transfer_id, path);
            }
            Ok(result)
        }
        other => {
            let normalized = normalize_interruption(other, paused);
            match &normalized {
                Err(AppError::Cancelled) => {
                    let _ = tokio::fs::remove_file(&checkpoint.partial_path).await;
                    let _ = checkpoints.remove(&transfer_id).await;
                }
                Err(AppError::TransferPaused) => {}
                Err(AppError::Integrity) => {
                    let _ = checkpoints.mark_failed(&transfer_id, false).await;
                }
                Err(_) => {
                    let _ = checkpoints.mark_failed(&transfer_id, true).await;
                }
                Ok(_) => {}
            }
            normalized
        }
    };
    emit_terminal(
        &app,
        &transfer_id,
        TransferDirection::Download,
        progress.load(Ordering::Relaxed),
        &result,
    );
    result
}

async fn refresh_remote(
    api: &KoofrApi,
    checkpoints: &TransferCheckpointStore,
    checkpoint: &mut DownloadCheckpoint,
) -> Result<(), AppError> {
    let mount_id = MountId::parse(checkpoint.mount_id.clone())?;
    let remote_path = RemotePath::parse(checkpoint.remote_path.clone())?;
    let info = api.file_info(&mount_id, &remote_path).await?;
    let size = expected_size(&info)?;
    let hash_changed = !checkpoint.remote_hash.is_empty()
        && !info.hash.is_empty()
        && checkpoint.remote_hash != info.hash;
    if checkpoint.expected_size != size
        || checkpoint.remote_modified != info.modified
        || hash_changed
    {
        truncate_partial(checkpoint).await?;
        checkpoint.expected_size = size;
        checkpoint.remote_hash = info.hash;
        checkpoint.remote_modified = info.modified;
        checkpoints
            .insert(TransferCheckpoint::Download(checkpoint.clone()))
            .await?;
    }
    Ok(())
}

struct DownloadEffects<'a> {
    manager: &'a TransferManager,
    logger: &'a AppLogger,
    report_running: &'a (dyn Fn(u64, u64) + Sync),
}

async fn download_inner(
    effects: DownloadEffects<'_>,
    api: &KoofrApi,
    cancel: &CancellationToken,
    checkpoint: &DownloadCheckpoint,
    progress: Arc<AtomicU64>,
    verify_hash: bool,
) -> Result<TransferResult, AppError> {
    let mount_id = MountId::parse(checkpoint.mount_id.clone())?;
    let remote_path = RemotePath::parse(checkpoint.remote_path.clone())?;
    let offset = partial_length(checkpoint).await?;
    let logger = effects.logger;
    let transfer_id = Some(checkpoint.transfer_id.as_str());
    logger.debug(
        "transfer",
        "download_offset_selected",
        transfer_id,
        serde_json::Map::from_iter([
            ("offset".to_owned(), offset.into()),
            ("totalBytes".to_owned(), checkpoint.expected_size.into()),
        ]),
    );
    if offset == checkpoint.expected_size {
        let output = open_partial(checkpoint, ResponseMode::Append).await?;
        output.sync_all().await?;
        drop(output);
        return finish_download(logger, checkpoint, cancel, verify_hash).await;
    }
    let response = tokio::select! {
        result = api.download_response_from(&mount_id, &remote_path, offset) => result?,
        () = cancel.cancelled() => return Err(AppError::Cancelled),
    };
    let mode = response_mode(
        offset,
        response.status(),
        response.headers().get(reqwest::header::CONTENT_RANGE),
        checkpoint.expected_size,
    )?;
    let transferred = if mode == ResponseMode::Append {
        offset
    } else {
        0
    };
    logger.debug(
        "transfer",
        "download_response_accepted",
        transfer_id,
        serde_json::Map::from_iter([
            ("httpStatus".to_owned(), response.status().as_u16().into()),
            ("resumedAt".to_owned(), transferred.into()),
        ]),
    );
    let mut output = open_partial(checkpoint, mode).await?;
    progress.store(transferred, Ordering::Relaxed);
    (effects.report_running)(transferred, checkpoint.expected_size);
    let mut stream = response.bytes_stream();
    let mut transferred = transferred;
    loop {
        let next = tokio::select! {
            item = next_body_chunk(&mut stream) => item?,
            () = cancel.cancelled() => return Err(AppError::Cancelled),
        };
        match next {
            Some(chunk) => {
                effects
                    .manager
                    .throttle(&checkpoint.transfer_id, chunk.len(), cancel)
                    .await?;
                output.write_all(&chunk).await?;
                transferred = transferred.saturating_add(chunk.len() as u64);
                progress.store(transferred, Ordering::Relaxed);
                (effects.report_running)(transferred, checkpoint.expected_size);
            }
            None => break,
        }
    }
    if transferred != checkpoint.expected_size || cancel.is_cancelled() {
        return Err(AppError::IncompleteTransfer);
    }
    output.flush().await?;
    output.sync_all().await?;
    drop(output);
    finish_download(logger, checkpoint, cancel, verify_hash).await
}

async fn finish_download(
    logger: &crate::logging::AppLogger,
    checkpoint: &DownloadCheckpoint,
    cancel: &CancellationToken,
    verify_hash: bool,
) -> Result<TransferResult, AppError> {
    let transfer_id = Some(checkpoint.transfer_id.as_str());
    let integrity_status = logger
        .trace(
            "transfer",
            "download_verify_integrity",
            transfer_id,
            super::verify_file_integrity(
                &checkpoint.partial_path,
                &checkpoint.remote_hash,
                cancel,
                verify_hash,
            ),
        )
        .await?;
    let published = logger
        .trace(
            "transfer",
            "download_publish",
            transfer_id,
            publish_without_overwrite(
                checkpoint.partial_path.clone(),
                checkpoint.local_path.clone(),
            ),
        )
        .await?;
    Ok(TransferResult {
        transfer_id: checkpoint.transfer_id.clone(),
        bytes_transferred: checkpoint.expected_size,
        file: None,
        integrity_status,
        local_path: Some(published),
    })
}

fn expected_size(info: &FileInfo) -> Result<u64, AppError> {
    if info.entry_type != "file" {
        return Err(AppError::InvalidInput("remote download file"));
    }
    u64::try_from(info.size).map_err(|_| AppError::InvalidInput("remote file size"))
}

async fn account_owner(api: &KoofrApi) -> Result<String, AppError> {
    api.recovery_scope().await
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use httpmock::{Method::GET, MockServer};

    use super::*;
    use crate::{logging::LogConfig, settings::LogLevel};

    #[tokio::test]
    async fn resumes_at_the_partial_length_and_reports_progress_without_a_window() {
        let directory =
            std::env::temp_dir().join(format!("suitcase-download-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir(&directory).await.unwrap();
        let existing = directory.join("example.bin");
        let partial = directory.join("partial");
        tokio::fs::write(&existing, b"keep").await.unwrap();
        tokio::fs::write(&partial, b"ab").await.unwrap();

        let server = MockServer::start_async().await;
        let response = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/content/api/v2/mounts/mount_1/files/get")
                    .query_param("path", "/example.bin")
                    .header("range", "bytes=2-");
                then.status(206)
                    .header("content-range", "bytes 2-3/4")
                    .body("cd");
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).unwrap();
        api.set_test_session("test-session").await;
        let checkpoint = DownloadCheckpoint {
            transfer_id: uuid::Uuid::new_v4().to_string(),
            owner_id: "owner".to_owned(),
            mount_id: "mount_1".to_owned(),
            remote_path: "/example.bin".to_owned(),
            local_path: existing.clone(),
            partial_path: partial.clone(),
            expected_size: 4,
            remote_hash: String::new(),
            remote_modified: 0,
            resume_allowed: true,
            retained_at: 0,
        };
        let logger = AppLogger::initialize(LogConfig {
            directory: directory.clone(),
            level: LogLevel::Error,
            retention_days: 1,
            max_file_bytes: 1024,
        })
        .unwrap();
        let manager = TransferManager::default();
        let marks = Mutex::new(Vec::new());
        let result = download_inner(
            DownloadEffects {
                manager: &manager,
                logger: &logger,
                report_running: &|bytes, total| marks.lock().unwrap().push((bytes, total)),
            },
            &api,
            &CancellationToken::new(),
            &checkpoint,
            Arc::new(AtomicU64::new(2)),
            false,
        )
        .await
        .unwrap();

        response.assert_async().await;
        let published = result.local_path.unwrap();
        assert_ne!(published, existing);
        assert_eq!(tokio::fs::read(&published).await.unwrap(), b"abcd");
        assert_eq!(tokio::fs::read(&existing).await.unwrap(), b"keep");
        assert!(!partial.exists());
        assert_eq!(*marks.lock().unwrap(), [(2, 4), (4, 4)]);
        drop(logger);
        tokio::fs::remove_dir_all(directory).await.unwrap();
    }
}
