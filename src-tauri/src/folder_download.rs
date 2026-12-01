use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

use tauri::{AppHandle, Manager, ipc::Channel};
use tokio::{io::AsyncWriteExt, sync::Semaphore};
use tokio_util::sync::CancellationToken;

use crate::{
    error::AppError,
    file_ops::{MountId, RemoteName, RemotePath, safe_suggested_file_name},
    koofr_api::KoofrApi,
    transfer::{
        NetworkRetryPolicy, NetworkRetryRequest, RestoreParts, TransferDirection, TransferManager,
        TransferResult, TransferState, emit_progress, emit_terminal, should_retry_network,
        wait_for_network_retry,
    },
};

mod manifest;
mod split_choice;
use manifest::{FolderManifest, FolderSource, scan_folder};
pub use split_choice::{FolderSplitChoice, FolderSplitChoices, FolderSplitOffer};

#[cfg(test)]
mod test_support;

#[derive(Clone, Debug)]
pub struct FolderDownloadTarget(PathBuf);

impl FolderDownloadTarget {
    pub async fn from_parent(parent: PathBuf, name: &RemoteName) -> Result<Self, AppError> {
        if !parent.is_absolute() {
            return Err(AppError::InvalidInput("local download parent"));
        }
        let metadata = tokio::fs::symlink_metadata(&parent).await?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(AppError::InvalidInput("local download parent"));
        }
        let preferred = safe_suggested_file_name(name);
        for index in 1_u64.. {
            let candidate = if index == 1 {
                preferred.clone()
            } else {
                numbered_name(&preferred, index)
            };
            let target = parent.join(candidate);
            if !tokio::fs::try_exists(&target).await? {
                return Self::from_selected(target).await;
            }
        }
        unreachable!()
    }

    pub async fn from_selected(path: PathBuf) -> Result<Self, AppError> {
        if !path.is_absolute() || path.file_name().is_none() {
            return Err(AppError::InvalidInput("local folder download path"));
        }
        if tokio::fs::try_exists(&path).await? {
            return Err(AppError::Conflict);
        }
        let parent = path
            .parent()
            .ok_or(AppError::InvalidInput("local download parent"))?;
        let metadata = tokio::fs::symlink_metadata(parent).await?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(AppError::InvalidInput("local download parent"));
        }
        Ok(Self(path))
    }

    pub fn as_path(&self) -> &Path {
        &self.0
    }

    fn staging_path(&self) -> Result<PathBuf, AppError> {
        let name = self
            .0
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(AppError::InvalidInput("local folder download name"))?;
        Ok(self
            .0
            .with_file_name(format!(".{name}.koofr-part-{}", uuid::Uuid::new_v4())))
    }
}

pub struct FolderDownloadRequest {
    pub transfer_id: String,
    pub mount_id: MountId,
    pub remote_path: RemotePath,
    pub target: FolderDownloadTarget,
    pub split_offer: Channel<FolderSplitOffer>,
}

pub struct FolderDownloadContext<'a> {
    pub app: AppHandle,
    pub api: &'a KoofrApi,
    pub manager: &'a TransferManager,
    pub retry_policy: NetworkRetryPolicy,
}

pub async fn download_folder(
    context: FolderDownloadContext<'_>,
    request: FolderDownloadRequest,
) -> Result<TransferResult, AppError> {
    let registration = context.manager.register_scoped(&request.transfer_id)?;
    let cancel = registration.token().clone();
    emit_progress(
        &context.app,
        &request.transfer_id,
        TransferDirection::Download,
        TransferState::Queued,
        0,
        None,
    );
    let progress = Arc::new(AtomicU64::new(0));
    let app = context.app.clone();
    let transfer_id = request.transfer_id.clone();
    let progress_for_events = progress.clone();
    let verify_hash = context
        .app
        .state::<crate::AppState>()
        .settings
        .download_behavior()
        .await
        .verify_hash_after_download;
    let state = context.app.state::<crate::AppState>();
    let mut executor = FolderExecutor {
        api: context.api,
        manager: context.manager,
        mount_id: &request.mount_id,
        target: &request.target,
        cancel: &cancel,
        scan_slots: &state.folder_scan_slots,
        verify_hash,
        split_offer: Some((&state.folder_split_choices, &request.split_offer)),
        restore_packages: None,
        progress: move |transferred, total| {
            progress_for_events.store(transferred, Ordering::Relaxed);
            emit_progress(
                &app,
                &transfer_id,
                TransferDirection::Download,
                TransferState::Running,
                transferred,
                total,
            );
        },
    };
    let mut retries_completed = 0_u32;
    let result = loop {
        let result = state
            .logger
            .trace(
                "transfer",
                "download_folder_attempt",
                Some(&request.transfer_id),
                executor.run(request.remote_path.clone(), &request.transfer_id),
            )
            .await;
        if !should_retry_network(&result, context.retry_policy, retries_completed) {
            break result;
        }
        retries_completed = retries_completed.saturating_add(1);
        if let Err(error) = wait_for_network_retry(NetworkRetryRequest {
            app: &context.app,
            cancel: &cancel,
            transfer_id: &request.transfer_id,
            direction: TransferDirection::Download,
            retry_attempt: retries_completed,
            bytes_transferred: progress.load(Ordering::Relaxed),
            total_bytes: None,
            split_progress: None,
            policy: context.retry_policy,
        })
        .await
        {
            break Err(error);
        }
    };
    let paused = registration.finish();
    let result = match result {
        Err(AppError::Cancelled) if paused => Err(AppError::TransferPaused),
        other => other,
    };
    emit_terminal(
        &context.app,
        &request.transfer_id,
        TransferDirection::Download,
        progress.load(Ordering::Relaxed),
        &result,
    );
    result
}

struct FolderExecutor<'a, F> {
    api: &'a KoofrApi,
    manager: &'a TransferManager,
    mount_id: &'a MountId,
    target: &'a FolderDownloadTarget,
    cancel: &'a CancellationToken,
    scan_slots: &'a Semaphore,
    verify_hash: bool,
    split_offer: Option<(&'a FolderSplitChoices, &'a Channel<FolderSplitOffer>)>,
    restore_packages: Option<bool>,
    progress: F,
}

impl<F> FolderExecutor<'_, F>
where
    F: FnMut(u64, Option<u64>),
{
    async fn run(
        &mut self,
        remote_path: RemotePath,
        transfer_id: &str,
    ) -> Result<TransferResult, AppError> {
        let manifest = self.prepare_manifest(remote_path).await?;
        let _permit = self
            .manager
            .acquire(TransferDirection::Download, self.cancel)
            .await?;
        self.ensure_active()?;
        FolderDownloadTarget::from_selected(self.target.0.clone()).await?;
        let staging = self.target.staging_path()?;
        tokio::fs::create_dir(&staging).await?;
        let result = self.run_staged(&manifest, transfer_id, &staging).await;
        if let Err(error) = result {
            // Report why the download stopped, not a later clean-up problem.
            let _ = tokio::fs::remove_dir_all(&staging).await;
            return Err(error);
        }
        result
    }

    async fn prepare_manifest(
        &mut self,
        remote_path: RemotePath,
    ) -> Result<FolderManifest, AppError> {
        let scan = {
            let _slot = tokio::select! {
                biased;
                () = self.cancel.cancelled() => return Err(AppError::Cancelled),
                result = self.scan_slots.acquire() => result.map_err(|_| AppError::Cancelled)?,
            };
            scan_folder(
                self.api,
                self.mount_id,
                &remote_path,
                self.cancel,
                self.restore_packages != Some(false),
            )
            .await?
        };
        let count = scan.package_count();
        if count > 0
            && self.restore_packages.is_none()
            && let Some((choices, channel)) = self.split_offer
        {
            self.restore_packages = Some(choices.ask(channel, count, self.cancel).await?);
        }
        scan.into_manifest(remote_path, self.restore_packages == Some(true))
    }

    async fn run_staged(
        &mut self,
        manifest: &FolderManifest,
        transfer_id: &str,
        staging: &Path,
    ) -> Result<TransferResult, AppError> {
        (self.progress)(0, Some(manifest.total_bytes));
        for directory in &manifest.directories {
            self.ensure_active()?;
            tokio::fs::create_dir_all(staging.join(directory)).await?;
        }
        let (transferred, integrity_status) =
            self.download_files(manifest, staging, transfer_id).await?;
        self.ensure_active()?;
        let published = crate::file_ops::publish_without_overwrite(
            staging.to_path_buf(),
            self.target.as_path().to_path_buf(),
        )
        .await?;
        Ok(TransferResult {
            transfer_id: transfer_id.to_owned(),
            bytes_transferred: transferred,
            file: None,
            integrity_status,
            local_path: Some(published),
        })
    }

    async fn download_files(
        &mut self,
        manifest: &FolderManifest,
        staging: &Path,
        transfer_id: &str,
    ) -> Result<(u64, crate::transfer::IntegrityStatus), AppError> {
        let mut transferred = 0_u64;
        let mut integrity_status = if self.verify_hash {
            crate::transfer::IntegrityStatus::Verified
        } else {
            crate::transfer::IntegrityStatus::NotRequested
        };
        if !manifest.files.is_empty()
            && manifest
                .files
                .iter()
                .all(|file| matches!(file.source, FolderSource::Split(_)))
        {
            integrity_status = crate::transfer::IntegrityStatus::Verified;
        }
        for file in &manifest.files {
            self.ensure_active()?;
            let hash = match &file.source {
                FolderSource::Split(identity) => {
                    let restore = RestoreParts {
                        api: self.api,
                        manager: self.manager,
                        mount: self.mount_id,
                        path: &file.remote_path,
                        transfer_id,
                        cancel: self.cancel,
                    };
                    restore
                        .restore_in_folder(identity, &staging.join(&file.relative_path), |bytes| {
                            (self.progress)(transferred + bytes, Some(manifest.total_bytes));
                        })
                        .await?;
                    transferred += file.size;
                    continue;
                }
                FolderSource::File(hash) => hash,
            };
            let response = tokio::select! {
                result = self.api.download_response(self.mount_id, &file.remote_path) => result?,
                () = self.cancel.cancelled() => return Err(AppError::Cancelled),
            };
            if response
                .content_length()
                .is_some_and(|length| length != file.size)
            {
                return Err(AppError::IncompleteTransfer);
            }
            let output_path = staging.join(&file.relative_path);
            let mut output = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&output_path)
                .await?;
            let mut stream = response.bytes_stream();
            let file_start = transferred;
            loop {
                let next = tokio::select! {
                    item = crate::koofr_api::next_body_chunk(&mut stream) => item?,
                    () = self.cancel.cancelled() => return Err(AppError::Cancelled),
                };
                match next {
                    Some(chunk) => {
                        self.manager
                            .throttle(transfer_id, chunk.len(), self.cancel)
                            .await?;
                        output.write_all(&chunk).await?;
                        transferred = transferred
                            .checked_add(chunk.len() as u64)
                            .ok_or(AppError::IncompleteTransfer)?;
                        (self.progress)(transferred, Some(manifest.total_bytes));
                    }
                    None => break,
                }
            }
            if transferred - file_start != file.size {
                return Err(AppError::IncompleteTransfer);
            }
            output.flush().await?;
            output.sync_all().await?;
            drop(output);
            let file_status = crate::transfer::verify_file_integrity(
                &output_path,
                hash,
                self.cancel,
                self.verify_hash,
            )
            .await?;
            if file_status == crate::transfer::IntegrityStatus::Unavailable {
                integrity_status = file_status;
            }
        }
        Ok((transferred, integrity_status))
    }

    fn ensure_active(&self) -> Result<(), AppError> {
        if self.cancel.is_cancelled() {
            Err(AppError::Cancelled)
        } else {
            Ok(())
        }
    }
}

fn allocate_local_segment(name: &RemoteName, used_names: &mut HashSet<String>) -> String {
    let sanitized = safe_suggested_file_name(name);
    if used_names.insert(sanitized.to_lowercase()) {
        return sanitized;
    }

    let (stem, extension) = split_extension(&sanitized);
    for index in 2_u64.. {
        let candidate = numbered_name_parts(stem, extension, index);
        if used_names.insert(candidate.to_lowercase()) {
            return candidate;
        }
    }
    unreachable!()
}

fn numbered_name(name: &str, index: u64) -> String {
    let (stem, extension) = split_extension(name);
    numbered_name_parts(stem, extension, index)
}

fn numbered_name_parts(stem: &str, extension: &str, index: u64) -> String {
    let suffix = format!(" ({index})");
    let extension_budget = 255_usize.saturating_sub(suffix.len());
    let fitted_extension = truncate_utf16(extension, extension_budget);
    let stem_budget = extension_budget.saturating_sub(fitted_extension.encode_utf16().count());
    format!(
        "{}{}{}",
        truncate_utf16(stem, stem_budget),
        suffix,
        fitted_extension
    )
}

fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.').filter(|position| *position > 0) {
        Some(position) => (&name[..position], &name[position..]),
        None => (name, ""),
    }
}

fn truncate_utf16(value: &str, max_units: usize) -> String {
    let mut units = 0_usize;
    value
        .chars()
        .take_while(|character| {
            let next = units + character.len_utf16();
            if next > max_units {
                false
            } else {
                units = next;
                true
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use httpmock::MockServer;
    use serde_json::json;
    use sha2::{Digest, Sha256};

    use crate::file_ops::RemoteName;

    use super::{
        FolderDownloadTarget, FolderSplitChoice,
        test_support::{
            authenticated_api, choose_and_run, file_json, mock_content, mock_listing, mock_token,
            run_executor, temporary_parent,
        },
    };

    #[tokio::test]
    async fn downloads_nested_folder_and_preserves_empty_directories() {
        // Given a nested remote folder, an empty directory, and authenticated API access.
        let server = MockServer::start_async().await;
        mock_token(&server).await;
        mock_listing(
            &server,
            "/资料",
            json!({"files": [
                file_json("note.txt", "file", 5),
                file_json("子目录", "dir", 0),
                file_json("空目录", "dir", 0)
            ]}),
        )
        .await;
        mock_listing(
            &server,
            "/资料/子目录",
            json!({"files": [file_json("你好.txt", "file", 6)]}),
        )
        .await;
        mock_listing(&server, "/资料/空目录", json!({"files": []})).await;
        mock_content(&server, "/资料/note.txt", "hello").await;
        mock_content(&server, "/资料/子目录/你好.txt", "world!").await;
        let api = authenticated_api(&server).await;
        let parent = temporary_parent("nested").await;
        let target = FolderDownloadTarget::from_parent(
            parent.clone(),
            &RemoteName::parse("资料".to_owned()).expect("folder name"),
        )
        .await
        .expect("download target");

        // When the folder transfer completes.
        let result = run_executor(&api, &target, "/资料")
            .await
            .expect("folder download");

        // Then all files and empty directories exist under the final target.
        assert_eq!(result.bytes_transferred, 11);
        assert_eq!(
            tokio::fs::read(target.as_path().join("note.txt"))
                .await
                .unwrap(),
            b"hello"
        );
        assert_eq!(
            tokio::fs::read(target.as_path().join("子目录").join("你好.txt"))
                .await
                .unwrap(),
            b"world!"
        );
        assert!(target.as_path().join("空目录").is_dir());
        tokio::fs::remove_dir_all(parent)
            .await
            .expect("remove test directory");
    }

    #[tokio::test]
    async fn asks_before_restoring_nested_packages_and_preserves_extra_files_and_siblings() {
        let server = MockServer::start_async().await;
        mock_token(&server).await;
        let hash = |bytes: &[u8]| {
            Sha256::digest(bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        };
        let manifest = json!({
            "format": "raw-binary-concatenation", "version": 1,
            "fileName": "report.pdf", "totalBytes": 4, "partBytes": 2, "fileSha256": hash(b"abcd"),
            "parts": [
                {"index": 0, "size": 2, "sha256": hash(b"ab")},
                {"index": 1, "size": 2, "sha256": hash(b"cd")}
            ]
        })
        .to_string();
        mock_listing(
            &server,
            "/Root",
            json!({"files": [file_json("Level", "dir", 0)]}),
        )
        .await;
        mock_listing(
            &server,
            "/Root/Level",
            json!({"files": [
                file_json("Renamed package", "dir", 0),
                file_json("report.pdf", "file", 8)
            ]}),
        )
        .await;
        mock_listing(
            &server,
            "/Root/Level/Renamed package",
            json!({"files": [
                file_json("manifest.json", "file", manifest.len() as i64),
                file_json("part-0000000001.bin", "file", 2),
                file_json("part-0000000002.bin", "file", 2),
                file_json("restore.sh", "file", 6),
                file_json("notes.txt", "file", 4)
            ]}),
        )
        .await;
        mock_content(&server, "/Root/Level/report.pdf", "existing").await;
        for (name, body) in [
            ("manifest.json", manifest.as_str()),
            ("part-0000000001.bin", "ab"),
            ("part-0000000002.bin", "cd"),
            ("restore.sh", "script"),
            ("notes.txt", "keep"),
        ] {
            mock_content(
                &server,
                &format!("/Root/Level/Renamed package/{name}"),
                body,
            )
            .await;
        }
        let api = authenticated_api(&server).await;
        let parent = temporary_parent("split-choice").await;
        let restored = FolderDownloadTarget::from_parent(
            parent.clone(),
            &RemoteName::parse("Restored".to_owned()).unwrap(),
        )
        .await
        .unwrap();
        let result = choose_and_run(&api, &restored, "/Root", FolderSplitChoice::Restore)
            .await
            .unwrap();
        assert_eq!(result.bytes_transferred, 16);
        assert_eq!(
            tokio::fs::read(restored.as_path().join("Level/report.pdf"))
                .await
                .unwrap(),
            b"existing"
        );
        assert_eq!(
            tokio::fs::read(restored.as_path().join("Level/report (2).pdf"))
                .await
                .unwrap(),
            b"abcd"
        );
        let remaining = restored.as_path().join("Level/Renamed package");
        assert_eq!(
            tokio::fs::read(remaining.join("notes.txt")).await.unwrap(),
            b"keep"
        );
        assert!(!remaining.join("manifest.json").exists());
        assert!(!remaining.join("restore.sh").exists());
        assert!(!remaining.join("part-0000000001.bin").exists());

        let raw = FolderDownloadTarget::from_parent(
            parent.clone(),
            &RemoteName::parse("Raw".to_owned()).unwrap(),
        )
        .await
        .unwrap();
        choose_and_run(&api, &raw, "/Root", FolderSplitChoice::Keep)
            .await
            .unwrap();
        assert_eq!(
            tokio::fs::read(
                raw.as_path()
                    .join("Level/Renamed package/part-0000000002.bin")
            )
            .await
            .unwrap(),
            b"cd"
        );
        assert!(!raw.as_path().join("Level/report (2).pdf").exists());

        let cancelled = FolderDownloadTarget::from_parent(
            parent.clone(),
            &RemoteName::parse("Cancelled".to_owned()).unwrap(),
        )
        .await
        .unwrap();
        assert!(matches!(
            choose_and_run(&api, &cancelled, "/Root", FolderSplitChoice::Cancel).await,
            Err(crate::error::AppError::Cancelled)
        ));
        assert!(!cancelled.as_path().exists());
        assert_eq!(std::fs::read_dir(&parent).unwrap().count(), 2);
        tokio::fs::remove_dir_all(parent).await.unwrap();
    }

    #[tokio::test]
    async fn failed_folder_download_leaves_no_final_or_staging_tree() {
        // Given a remote file whose response is shorter than its listed size.
        let server = MockServer::start_async().await;
        mock_token(&server).await;
        mock_listing(
            &server,
            "/broken",
            json!({"files": [file_json("broken.bin", "file", 5)]}),
        )
        .await;
        mock_content(&server, "/broken/broken.bin", "bad").await;
        let api = authenticated_api(&server).await;
        let parent = temporary_parent("failure").await;
        let target = FolderDownloadTarget::from_parent(
            parent.clone(),
            &RemoteName::parse("broken".to_owned()).expect("folder name"),
        )
        .await
        .expect("download target");

        // When the folder transfer fails integrity validation.
        let result = run_executor(&api, &target, "/broken").await;

        // Then neither a final folder nor a hidden staging tree remains.
        assert!(matches!(
            result,
            Err(crate::error::AppError::IncompleteTransfer)
        ));
        assert!(!target.as_path().exists());
        assert!(
            std::fs::read_dir(&parent)
                .expect("read parent")
                .next()
                .is_none()
        );
        tokio::fs::remove_dir_all(parent)
            .await
            .expect("remove test directory");
    }
}
