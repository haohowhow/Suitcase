use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tokio::{
    fs::{File, OpenOptions},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom},
};
use tokio_util::sync::CancellationToken;

use crate::{
    AppState,
    download_history::{DownloadLocalKind, NewDownloadHistoryItem},
    error::AppError,
    file_ops::{
        MountId, RemoteName, RemotePath, is_reparse_point, publish_without_overwrite,
        safe_suggested_file_name, validate_download_parent,
    },
    koofr_api::{FileInfo, KoofrApi, next_body_chunk},
    local_access::SplitDownloadGrant,
};

use super::{
    IntegrityStatus, NetworkRetryPolicy, NetworkRetryRequest, RecoveryKind, SplitProgress,
    TransferDirection, TransferManager, TransferResult, TransferState,
    checkpoint::{SplitDownloadCheckpoint, TransferCheckpoint},
    emit_progress_with_split, emit_terminal,
    model::SplitPostProcessing,
    normalize_interruption,
    range::{ResponseMode, response_mode},
    should_retry_network,
    split_package::{MANIFEST_NAME, SplitManifest, SplitPart, encode_sha256, part_file_name},
    wait_for_network_retry,
};

const MAX_MANIFEST_BYTES: usize = 8 * 1024 * 1024;
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(60);
const HASH_PROGRESS_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitPackageIdentity {
    pub file_name: String,
    pub total_bytes: u64,
    part_bytes: u64,
    pub manifest_sha256: String,
}

impl SplitPackageIdentity {
    pub(super) fn progress_at(&self, bytes: u64) -> Result<SplitProgress, AppError> {
        if self.part_bytes == 0 {
            return Err(AppError::InvalidInput("split progress"));
        }
        let completed = if bytes >= self.total_bytes {
            self.total_bytes.div_ceil(self.part_bytes)
        } else {
            bytes / self.part_bytes
        };
        SplitProgress::new(
            self.total_bytes,
            self.part_bytes,
            usize::try_from(completed).map_err(|_| AppError::InvalidInput("split part count"))?,
        )
    }
}

pub(crate) async fn probe_split_manifest(
    api: &KoofrApi,
    mount: &MountId,
    package_path: &RemotePath,
) -> Result<Option<(SplitManifest, SplitPackageIdentity)>, AppError> {
    match read_manifest_inner(api, mount, package_path, true).await {
        Ok(package) => Ok(Some(package)),
        Err(AppError::InvalidInput(_) | AppError::IncompleteTransfer | AppError::NotFound) => {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

pub(crate) async fn listed_split_package(
    api: &KoofrApi,
    mount: &MountId,
    package_path: &RemotePath,
    files: &[FileInfo],
) -> Result<Option<(SplitManifest, SplitPackageIdentity)>, AppError> {
    if !files.iter().any(|file| {
        file.name == MANIFEST_NAME
            && file.entry_type == "file"
            && file.size <= MAX_MANIFEST_BYTES as i64
    }) {
        return Ok(None);
    }
    let first_part = part_file_name(0);
    if !files
        .iter()
        .any(|file| file.name == first_part && file.entry_type == "file")
    {
        return Ok(None);
    }
    let Some((manifest, identity)) = probe_split_manifest(api, mount, package_path).await? else {
        return Ok(None);
    };
    Ok(split_parts_match(&manifest, files).then_some((manifest, identity)))
}

pub(crate) fn split_parts_match(manifest: &SplitManifest, files: &[FileInfo]) -> bool {
    let names = files
        .iter()
        .filter(|file| file.entry_type == "file")
        .map(|file| (file.name.as_str(), file.size))
        .collect::<std::collections::HashMap<_, _>>();
    manifest.parts.iter().all(|part| {
        // Connected providers may omit size in a listing. The transfer checks the
        // exact byte count and SHA-256 before this part can contribute to publication.
        names
            .get(part.file_name().as_str())
            .is_some_and(|&size| size < 0 || u64::try_from(size).ok() == Some(part.size))
    })
}

pub(crate) async fn read_manifest(
    api: &KoofrApi,
    mount: &MountId,
    package_path: &RemotePath,
) -> Result<(SplitManifest, SplitPackageIdentity), AppError> {
    read_manifest_inner(api, mount, package_path, false)
        .await
        .map_err(|error| match error {
            AppError::InvalidInput(_) | AppError::IncompleteTransfer => {
                AppError::InvalidInput("split package changed")
            }
            other => other,
        })
}

async fn read_manifest_inner(
    api: &KoofrApi,
    mount: &MountId,
    package_path: &RemotePath,
    probing: bool,
) -> Result<(SplitManifest, SplitPackageIdentity), AppError> {
    let path = package_path.join(&RemoteName::parse(MANIFEST_NAME.to_owned())?)?;
    let bytes = tokio::time::timeout(MANIFEST_TIMEOUT, async {
        let response = if probing {
            api.probe_download_response(mount, &path).await?
        } else {
            api.download_response(mount, &path).await?
        };
        if response.status() != reqwest::StatusCode::OK
            || response
                .content_length()
                .is_some_and(|len| len > MAX_MANIFEST_BYTES as u64)
        {
            return Err(AppError::InvalidInput("split manifest"));
        }
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = next_body_chunk(&mut stream).await? {
            if chunk.len() > MAX_MANIFEST_BYTES - bytes.len() {
                return Err(AppError::InvalidInput("split manifest"));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| AppError::NetworkStalled)??;
    decode_manifest(&bytes)
}

fn decode_manifest(bytes: &[u8]) -> Result<(SplitManifest, SplitPackageIdentity), AppError> {
    let manifest: SplitManifest =
        serde_json::from_slice(bytes).map_err(|_| AppError::InvalidInput("split manifest"))?;
    manifest.validate()?;
    let name = RemoteName::parse(manifest.file_name.clone())?;
    let stem = name
        .as_str()
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|number| {
            matches!(
                number,
                "¹" | "²" | "³" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
            )
        });
    if reserved || safe_suggested_file_name(&name) != name.as_str() {
        return Err(AppError::InvalidInput("split original name"));
    }
    let identity = SplitPackageIdentity {
        file_name: manifest.file_name.clone(),
        total_bytes: manifest.total_bytes,
        part_bytes: manifest.part_bytes,
        manifest_sha256: encode_sha256(&Sha256::digest(bytes)),
    };
    Ok((manifest, identity))
}

fn partial_path(target: &Path, transfer_id: &str) -> Result<PathBuf, AppError> {
    let id =
        uuid::Uuid::parse_str(transfer_id).map_err(|_| AppError::InvalidInput("transfer id"))?;
    if id.is_nil() || id.to_string() != transfer_id || target.file_name().is_none() {
        return Err(AppError::InvalidInput("split download path"));
    }
    Ok(target.with_file_name(format!(".koofr-part-{id}")))
}

fn checkpoint_parent(checkpoint: &SplitDownloadCheckpoint) -> Result<&Path, AppError> {
    let parent = checkpoint
        .local_path
        .parent()
        .ok_or(AppError::InvalidInput("split download path"))?;
    if !parent.is_absolute()
        || checkpoint.partial_path != partial_path(&checkpoint.local_path, &checkpoint.transfer_id)?
    {
        return Err(AppError::InvalidInput("split download path"));
    }
    Ok(parent)
}

async fn partial_length(checkpoint: &SplitDownloadCheckpoint) -> Result<Option<u64>, AppError> {
    checked_partial_length(checkpoint, checkpoint_parent(checkpoint)?).await
}

async fn checked_partial_length(
    checkpoint: &SplitDownloadCheckpoint,
    parent: &Path,
) -> Result<Option<u64>, AppError> {
    validate_download_parent(parent).await?;
    read_partial_length(checkpoint).await
}

async fn read_partial_length(
    checkpoint: &SplitDownloadCheckpoint,
) -> Result<Option<u64>, AppError> {
    match tokio::fs::symlink_metadata(&checkpoint.partial_path).await {
        Ok(metadata) if metadata.is_file() && !is_reparse_point(&metadata) => {
            Ok(Some(metadata.len()))
        }
        Ok(_) => Err(AppError::InvalidInput("split partial file")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub(super) async fn snapshot_partial_length(
    checkpoint: &SplitDownloadCheckpoint,
) -> Result<Option<u64>, AppError> {
    let parent = checkpoint_parent(checkpoint)?;
    // The checkpoint remains actionable even if its drive is offline or the
    // original directory was replaced. Only touch files at a usable location.
    Ok(checked_partial_length(checkpoint, parent)
        .await
        .unwrap_or(None))
}

pub async fn download_split_package(
    app: AppHandle,
    transfer_id: String,
    grant: SplitDownloadGrant,
) -> Result<TransferResult, AppError> {
    let local_path = grant.target.as_path().to_path_buf();
    let checkpoint = SplitDownloadCheckpoint {
        partial_path: partial_path(&local_path, &transfer_id)?,
        transfer_id,
        owner_id: grant.owner_id,
        mount_id: grant.mount_id.as_str().to_owned(),
        package_path: grant.package_path.as_str().to_owned(),
        local_path,
        package: grant.package,
        resume_allowed: true,
        retained_at: 0,
    };
    run(&app, checkpoint, Some(grant.manifest)).await
}

pub(super) async fn resume_split_package(
    app: AppHandle,
    checkpoint: SplitDownloadCheckpoint,
) -> Result<TransferResult, AppError> {
    run(&app, checkpoint, None).await
}

async fn run(
    app: &AppHandle,
    checkpoint: SplitDownloadCheckpoint,
    mut prepared_manifest: Option<SplitManifest>,
) -> Result<TransferResult, AppError> {
    let fresh = prepared_manifest.is_some();
    let state = app.state::<AppState>();
    let id = checkpoint.transfer_id.as_str();
    let registration = state.transfers.register_scoped(id)?;
    if state.api.recovery_scope().await? != checkpoint.owner_id {
        return Err(AppError::NotFound);
    }
    let cancel = registration.token();
    let mount = MountId::parse(checkpoint.mount_id.clone())?;
    let path = RemotePath::parse(checkpoint.package_path.clone())?;
    path.require_non_root()?;
    let initial_bytes = if fresh {
        partial_length(&checkpoint).await?
    } else {
        snapshot_partial_length(&checkpoint).await?
    };
    if !fresh {
        let current = state.transfer_checkpoints.get(id).await?;
        if !current.resume_allowed() {
            return Err(AppError::NotFound);
        }
    }
    if fresh {
        if initial_bytes.is_some() || state.transfer_checkpoints.get(id).await.is_ok() {
            return Err(AppError::DuplicateTransfer);
        }
        if let Err(error) = state
            .transfer_checkpoints
            .insert(TransferCheckpoint::SplitDownload(checkpoint.clone()))
            .await
        {
            let _ = state.transfer_checkpoints.remove(id).await;
            return Err(error);
        }
        let history = state.download_history.start(NewDownloadHistoryItem {
            transfer_id: id,
            owner_id: &checkpoint.owner_id,
            name: &checkpoint.package.file_name,
            mount_id: Some(&checkpoint.mount_id),
            remote_path: &checkpoint.package_path,
            local_path: &checkpoint.local_path,
            local_kind: DownloadLocalKind::File,
            recovery_kind: Some(RecoveryKind::ByteResume),
        });
        if let Err(error) = history {
            let _ = state.transfer_checkpoints.remove(id).await;
            return Err(error);
        }
    }
    let mut bytes = initial_bytes
        .unwrap_or(0)
        .min(checkpoint.package.total_bytes);
    let total = Some(checkpoint.package.total_bytes);
    let mut split = checkpoint.package.progress_at(bytes)?;
    emit_progress_with_split(
        app,
        id,
        TransferDirection::Download,
        TransferState::Queued,
        bytes,
        total,
        Some(split),
    );
    let retry_policy = NetworkRetryPolicy::from(state.settings.network_retry_settings().await);
    let restore = RestoreParts {
        api: &state.api,
        manager: &state.transfers,
        mount: &mount,
        path: &path,
        transfer_id: id,
        cancel,
    };
    let result = async {
        let _permit = state
            .transfers
            .acquire(TransferDirection::Download, cancel)
            .await?;
        state.transfer_checkpoints.mark_active(id).await?;
        let mut retries = 0_u32;
        let mut prefix = None;
        loop {
            let result = restore
                .attempt(
                    &checkpoint,
                    prepared_manifest.take(),
                    &mut prefix,
                    |transferred, completed, post_processing| {
                        bytes = transferred;
                        // The validated manifest provided these same bounds.
                        if let Ok(progress) = SplitProgress::new(
                            checkpoint.package.total_bytes,
                            checkpoint.package.part_bytes,
                            completed,
                        ) {
                            split = progress;
                        }
                        split.post_processing = post_processing;
                        emit_progress_with_split(
                            app,
                            id,
                            TransferDirection::Download,
                            TransferState::Running,
                            bytes,
                            total,
                            Some(split),
                        );
                    },
                )
                .await;
            if !should_retry_network(&result, retry_policy, retries) {
                break result;
            }
            retries = retries.saturating_add(1);
            wait_for_network_retry(NetworkRetryRequest {
                app,
                cancel,
                transfer_id: id,
                direction: TransferDirection::Download,
                retry_attempt: retries,
                bytes_transferred: bytes,
                total_bytes: total,
                split_progress: Some(split),
                policy: retry_policy,
            })
            .await?;
        }
    }
    .await;

    let paused = state.transfers.was_paused(id);
    let result = normalize_interruption(result, paused);
    match &result {
        Ok(completed) => {
            if let Some(path) = &completed.local_path {
                let _ = state.download_history.set_local_path(id, path);
                let _ = state.local_access.remember_download(id, path.clone());
            }
            let _ = state.transfer_checkpoints.remove(id).await;
        }
        Err(AppError::Cancelled) => {
            let _ = remove_partial(&checkpoint).await;
            let _ = state.transfer_checkpoints.remove(id).await;
        }
        Err(AppError::TransferPaused) => {}
        Err(AppError::InvalidInput("split package changed") | AppError::SplitFileIntegrity) => {
            let _ = state.transfer_checkpoints.mark_failed(id, false).await;
            if remove_partial(&checkpoint).await.is_ok() {
                let _ = state.transfer_checkpoints.remove(id).await;
            }
            state.download_history.disable_recovery(id);
        }
        Err(_) => {
            let _ = state.transfer_checkpoints.mark_failed(id, true).await;
        }
    }
    registration.finish();
    emit_terminal(app, id, TransferDirection::Download, bytes, &result);
    result
}

pub(super) async fn remove_partial(checkpoint: &SplitDownloadCheckpoint) -> Result<(), AppError> {
    let parent = checkpoint_parent(checkpoint)?;
    if validate_download_parent(parent).await.is_err() {
        return Ok(());
    }
    match read_partial_length(checkpoint).await {
        Ok(Some(_)) => match tokio::fs::remove_file(&checkpoint.partial_path).await {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        },
        Ok(None) | Err(AppError::InvalidInput("split partial file")) => Ok(()),
        Err(error) => Err(error),
    }
}

pub(crate) struct RestoreParts<'a> {
    pub api: &'a KoofrApi,
    pub manager: &'a TransferManager,
    pub mount: &'a MountId,
    pub path: &'a RemotePath,
    pub transfer_id: &'a str,
    pub cancel: &'a CancellationToken,
}

struct PartPrefix {
    start: u64,
    bytes: u64,
    hash: Sha256,
}

impl RestoreParts<'_> {
    pub(crate) async fn restore_in_folder(
        &self,
        expected: &SplitPackageIdentity,
        target: &Path,
        mut progress: impl FnMut(u64),
    ) -> Result<(), AppError> {
        let manifest = self.confirm_manifest(expected).await?;
        let mut output = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(target)
            .await?;
        let verified = self
            .restore(&mut output, &manifest, 0, &mut None, &mut |bytes, _, _| {
                progress(bytes)
            })
            .await;
        output.flush().await?;
        verified?;
        output.sync_all().await?;
        Ok(())
    }

    async fn confirm_manifest(
        &self,
        expected: &SplitPackageIdentity,
    ) -> Result<SplitManifest, AppError> {
        let (manifest, identity) = tokio::select! {
            result = read_manifest(self.api, self.mount, self.path) => result?,
            () = self.cancel.cancelled() => return Err(AppError::Cancelled),
        };
        if *expected != identity {
            return Err(AppError::InvalidInput("split package changed"));
        }
        Ok(manifest)
    }

    async fn attempt(
        &self,
        checkpoint: &SplitDownloadCheckpoint,
        prepared_manifest: Option<SplitManifest>,
        prefix: &mut Option<PartPrefix>,
        mut progress: impl FnMut(u64, usize, Option<SplitPostProcessing>),
    ) -> Result<TransferResult, AppError> {
        let manifest = match prepared_manifest {
            Some(manifest) => manifest,
            None => self.confirm_manifest(&checkpoint.package).await?,
        };
        let length = partial_length(checkpoint).await?;
        let mut output = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(length.is_none())
            .open(&checkpoint.partial_path)
            .await?;
        let existing_bytes = length.unwrap_or(0).min(manifest.total_bytes);
        if length.is_some_and(|len| len > existing_bytes) {
            output.set_len(existing_bytes).await?;
        }
        let verified = self
            .restore(
                &mut output,
                &manifest,
                existing_bytes,
                prefix,
                &mut progress,
            )
            .await;
        // Finish pending Tokio writes before allowing a new attempt to read the file.
        output.flush().await?;
        verified?;
        output.sync_all().await?;
        drop(output);
        if self.cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        let local_path = publish_without_overwrite(
            checkpoint.partial_path.clone(),
            checkpoint.local_path.clone(),
        )
        .await?;
        Ok(TransferResult {
            transfer_id: self.transfer_id.to_owned(),
            bytes_transferred: manifest.total_bytes,
            file: None,
            integrity_status: IntegrityStatus::Verified,
            local_path: Some(local_path),
        })
    }

    async fn restore(
        &self,
        output: &mut File,
        manifest: &SplitManifest,
        existing_bytes: u64,
        cached_prefix: &mut Option<PartPrefix>,
        progress: &mut impl FnMut(u64, usize, Option<SplitPostProcessing>),
    ) -> Result<(), AppError> {
        let mut start = 0_u64;
        let mut buffer = vec![0_u8; 128 * 1024];
        for (index, part) in manifest.parts.iter().enumerate() {
            let saved = existing_bytes.saturating_sub(start).min(part.size);
            // Complete staged parts are checked against the manifest in the final
            // disk pass so a retry can reach the interrupted part immediately.
            if saved == part.size {
                start += part.size;
                continue;
            }
            if !cached_prefix
                .as_ref()
                .is_some_and(|prefix| prefix.start == start && prefix.bytes == saved)
            {
                output.seek(SeekFrom::Start(start)).await?;
                let mut hash = Sha256::new();
                read_staged_bytes(output, saved, &mut buffer, self.cancel, |chunk| {
                    hash.update(chunk)
                })
                .await?;
                *cached_prefix = Some(PartPrefix {
                    start,
                    bytes: saved,
                    hash,
                });
            }
            // Hash the staged prefix before opening the HTTP stream. A retry can reuse
            // the hash covering the same part and on-disk offset during this run.
            output.seek(SeekFrom::Start(start + saved)).await?;
            let (response, mode) = self.part_response(part, saved).await?;
            let prefix = cached_prefix.as_mut().ok_or(AppError::LocalData)?;
            if mode == ResponseMode::Restart && saved > 0 {
                output.set_len(start).await?;
                output.seek(SeekFrom::Start(start)).await?;
                prefix.bytes = 0;
                prefix.hash = Sha256::new();
            }
            progress(start + prefix.bytes, index, None);
            let mut body = response.bytes_stream();
            loop {
                let next = tokio::select! {
                    item = next_body_chunk(&mut body) => item?,
                    () = self.cancel.cancelled() => return Err(AppError::Cancelled),
                };
                let Some(chunk) = next else { break };
                let chunk_size = chunk.len() as u64;
                if chunk_size > part.size - prefix.bytes {
                    return Err(AppError::IncompleteTransfer);
                }
                self.manager
                    .throttle(self.transfer_id, chunk.len(), self.cancel)
                    .await?;
                output.write_all(&chunk).await?;
                prefix.hash.update(&chunk);
                prefix.bytes += chunk_size;
                progress(start + prefix.bytes, index, None);
            }
            if prefix.bytes != part.size {
                return Err(AppError::IncompleteTransfer);
            }
            let part_hash = cached_prefix.take().ok_or(AppError::LocalData)?.hash;
            if !matches_hash(&part.sha256, part_hash) {
                output.set_len(start).await?;
                progress(start, index, None);
                return Err(AppError::Integrity);
            }
            start += part.size;
            progress(start, index + 1, None);
        }
        self.verify_merged_file(output, manifest, &mut buffer, progress)
            .await
    }

    async fn verify_merged_file(
        &self,
        output: &mut File,
        manifest: &SplitManifest,
        buffer: &mut [u8],
        progress: &mut impl FnMut(u64, usize, Option<SplitPostProcessing>),
    ) -> Result<(), AppError> {
        output.flush().await?;
        if output.metadata().await?.len() != manifest.total_bytes {
            return Err(AppError::IncompleteTransfer);
        }
        output.seek(SeekFrom::Start(0)).await?;
        let mut file_hash = Sha256::new();
        let mut bytes_hashed = 0_u64;
        let mut last_report = Instant::now();
        let mut report = |bytes_hashed| {
            progress(
                manifest.total_bytes,
                manifest.parts.len(),
                Some(SplitPostProcessing::Hashing {
                    bytes_hashed,
                    total_bytes: manifest.total_bytes,
                    remaining_seconds: None,
                }),
            )
        };
        report(0);
        for (index, part) in manifest.parts.iter().enumerate() {
            let start = bytes_hashed;
            let mut part_hash = Sha256::new();
            read_staged_bytes(output, part.size, buffer, self.cancel, |chunk| {
                part_hash.update(chunk);
                file_hash.update(chunk);
                bytes_hashed += chunk.len() as u64;
                if last_report.elapsed() >= HASH_PROGRESS_INTERVAL {
                    report(bytes_hashed);
                    last_report = Instant::now();
                }
            })
            .await?;
            if !matches_hash(&part.sha256, part_hash) {
                output.set_len(start).await?;
                progress(start, index, None);
                return Err(AppError::Integrity);
            }
        }
        if !matches_hash(&manifest.file_sha256, file_hash) {
            return Err(AppError::SplitFileIntegrity);
        }
        progress(manifest.total_bytes, manifest.parts.len(), None);
        Ok(())
    }

    async fn part_response(
        &self,
        part: &SplitPart,
        offset: u64,
    ) -> Result<(reqwest::Response, ResponseMode), AppError> {
        let path = self.path.join(&RemoteName::parse(part.file_name())?)?;
        let response = tokio::select! {
            result = self.api.download_response_from(self.mount, &path, offset) => result?,
            () = self.cancel.cancelled() => return Err(AppError::Cancelled),
        };
        let mode = response_mode(
            offset,
            response.status(),
            response.headers().get(reqwest::header::CONTENT_RANGE),
            part.size,
        )?;
        Ok((response, mode))
    }
}

fn matches_hash(expected: &str, hash: Sha256) -> bool {
    expected.eq_ignore_ascii_case(&encode_sha256(&hash.finalize()))
}

async fn read_staged_bytes(
    output: &mut File,
    mut remaining: u64,
    buffer: &mut [u8],
    cancel: &CancellationToken,
    mut consume: impl FnMut(&[u8]),
) -> Result<(), AppError> {
    while remaining > 0 {
        let count = remaining.min(buffer.len() as u64) as usize;
        let chunk = &mut buffer[..count];
        tokio::select! {
            result = output.read_exact(chunk) => { result?; }
            () = cancel.cancelled() => return Err(AppError::Cancelled),
        }
        consume(chunk);
        remaining -= chunk.len() as u64;
    }
    Ok(())
}

#[cfg(test)]
#[path = "split_download_tests.rs"]
mod tests;
