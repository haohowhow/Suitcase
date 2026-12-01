use std::path::Path;

use crate::error::AppError;

use super::{
    TransferDirection,
    checkpoint::{RecoveryKind, ResumableTransfer, TransferCheckpoint},
    split_download::snapshot_partial_length,
    split_part_io::committed_bytes,
    split_upload::split_progress,
};

pub(super) async fn snapshot(
    checkpoint: TransferCheckpoint,
) -> Result<ResumableTransfer, AppError> {
    match checkpoint {
        TransferCheckpoint::Download(checkpoint) => {
            let bytes_transferred =
                match tokio::fs::symlink_metadata(&checkpoint.partial_path).await {
                    Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                        metadata.len().min(checkpoint.expected_size)
                    }
                    Ok(_) => return Err(AppError::InvalidInput("partial download path")),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
                    Err(error) => return Err(AppError::Io(error)),
                };
            Ok(ResumableTransfer {
                transfer_id: checkpoint.transfer_id,
                name: file_name(&checkpoint.local_path)?,
                direction: TransferDirection::Download,
                recovery_kind: RecoveryKind::ByteResume,
                bytes_transferred,
                total_bytes: checkpoint.expected_size,
                split_progress: None,
            })
        }
        TransferCheckpoint::SplitDownload(checkpoint) => {
            let bytes_transferred = snapshot_partial_length(&checkpoint)
                .await?
                .unwrap_or(0)
                .min(checkpoint.package.total_bytes);
            let split_progress = Some(checkpoint.package.progress_at(bytes_transferred)?);
            Ok(ResumableTransfer {
                bytes_transferred,
                total_bytes: checkpoint.package.total_bytes,
                name: checkpoint.package.file_name,
                transfer_id: checkpoint.transfer_id,
                direction: TransferDirection::Download,
                recovery_kind: RecoveryKind::ByteResume,
                split_progress,
            })
        }
        TransferCheckpoint::VaultDownload(checkpoint) => {
            let encrypted_transferred =
                match tokio::fs::symlink_metadata(&checkpoint.partial_path).await {
                    Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                        metadata.len().min(checkpoint.expected_size)
                    }
                    Ok(_) => return Err(AppError::InvalidInput("vault partial download path")),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
                    Err(error) => return Err(AppError::Io(error)),
                };
            let total_bytes = super::vault::decrypted_total(checkpoint.expected_size)?;
            let bytes_transferred =
                super::vault::plaintext_progress(encrypted_transferred, total_bytes);
            Ok(ResumableTransfer {
                transfer_id: checkpoint.transfer_id,
                name: file_name(&checkpoint.local_path)?,
                direction: TransferDirection::Download,
                recovery_kind: RecoveryKind::ByteResume,
                bytes_transferred,
                total_bytes,
                split_progress: None,
            })
        }
        TransferCheckpoint::VaultUpload(checkpoint) => Ok(ResumableTransfer {
            transfer_id: checkpoint.transfer_id,
            name: file_name(&checkpoint.local_path)?,
            direction: TransferDirection::Upload,
            recovery_kind: RecoveryKind::Restart,
            bytes_transferred: 0,
            total_bytes: checkpoint.expected_size,
            split_progress: None,
        }),
        TransferCheckpoint::SplitUpload(checkpoint) => {
            let bytes_transferred = committed_bytes(&checkpoint);
            let split_progress = split_progress(&checkpoint)?;
            Ok(ResumableTransfer {
                transfer_id: checkpoint.transfer_id,
                name: file_name(&checkpoint.local_path)?,
                direction: TransferDirection::Upload,
                recovery_kind: RecoveryKind::ChunkResume,
                bytes_transferred,
                total_bytes: checkpoint.expected_size,
                split_progress: Some(split_progress),
            })
        }
        TransferCheckpoint::Upload(checkpoint) => Ok(ResumableTransfer {
            transfer_id: checkpoint.transfer_id,
            name: file_name(&checkpoint.local_path)?,
            direction: TransferDirection::Upload,
            recovery_kind: RecoveryKind::Restart,
            bytes_transferred: 0,
            total_bytes: checkpoint.expected_size,
            split_progress: None,
        }),
    }
}

fn file_name(path: &Path) -> Result<String, AppError> {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(str::to_owned)
        .ok_or(AppError::InvalidInput("checkpoint file name"))
}
