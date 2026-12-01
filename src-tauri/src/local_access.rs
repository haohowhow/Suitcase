use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use serde::Serialize;

use crate::{
    error::AppError,
    file_ops::{LocalDownloadPath, MountId, RemotePath},
    transfer::{SplitManifest, SplitPackageIdentity},
};

const MAX_PENDING_GRANTS: usize = 4096;
const MAX_COMPLETED_DOWNLOADS: usize = 100;
const MAX_PREPARED_SPLIT_DOWNLOADS: usize = 32;
const SPLIT_GRANT_LIFETIME: Duration = Duration::from_secs(60);

#[derive(Debug)]
enum LocalPathGrant {
    Upload(PathBuf),
    UploadFolder(PathBuf),
    Download(PathBuf),
    SplitDownload(Box<SplitDownloadGrant>),
    DownloadDirectory(PathBuf),
    SyncDirectory(PathBuf),
}

#[derive(Debug)]
pub struct SplitDownloadGrant {
    pub target: LocalDownloadPath,
    pub owner_id: String,
    pub mount_id: MountId,
    pub package_path: RemotePath,
    pub package: SplitPackageIdentity,
    pub manifest: SplitManifest,
    pub prepared_at: Instant,
}

impl SplitDownloadGrant {
    fn is_current(&self) -> bool {
        self.prepared_at.elapsed() < SPLIT_GRANT_LIFETIME
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileSelection {
    pub grant_id: String,
    pub file_name: String,
    pub local_path: Option<String>,
    pub file_size: Option<u64>,
    pub is_directory: bool,
}

#[derive(Default)]
pub struct LocalAccessManager {
    grants: Mutex<HashMap<String, LocalPathGrant>>,
    generation: AtomicU64,
    completed_downloads: Mutex<HashMap<String, PathBuf>>,
}

impl LocalAccessManager {
    pub fn grant_upload(&self, path: PathBuf) -> Result<LocalFileSelection, AppError> {
        self.insert(LocalPathGrant::Upload(path))
    }

    pub fn grant_download(&self, path: PathBuf) -> Result<LocalFileSelection, AppError> {
        self.insert(LocalPathGrant::Download(path))
    }

    pub fn grant_split_download(
        &self,
        grant: SplitDownloadGrant,
        generation: u64,
    ) -> Result<LocalFileSelection, AppError> {
        self.insert_many(
            vec![LocalPathGrant::SplitDownload(Box::new(grant))],
            generation,
        )?
        .pop()
        .ok_or(AppError::LocalData)
    }

    pub fn grant_download_directory(&self, path: PathBuf) -> Result<LocalFileSelection, AppError> {
        self.insert(LocalPathGrant::DownloadDirectory(path))
    }

    pub fn grant_sync_directory(&self, path: PathBuf) -> Result<LocalFileSelection, AppError> {
        self.insert(LocalPathGrant::SyncDirectory(path))
    }

    fn insert(&self, grant: LocalPathGrant) -> Result<LocalFileSelection, AppError> {
        self.insert_many(vec![grant], self.generation())?
            .pop()
            .ok_or(AppError::LocalData)
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    pub fn grant_upload_batch(
        &self,
        paths: Vec<(PathBuf, bool)>,
        generation: u64,
    ) -> Result<Vec<LocalFileSelection>, AppError> {
        self.insert_many(
            paths
                .into_iter()
                .map(|(path, directory)| {
                    if directory {
                        LocalPathGrant::UploadFolder(path)
                    } else {
                        LocalPathGrant::Upload(path)
                    }
                })
                .collect(),
            generation,
        )
    }

    fn insert_many(
        &self,
        grants: Vec<LocalPathGrant>,
        generation: u64,
    ) -> Result<Vec<LocalFileSelection>, AppError> {
        let selections = grants
            .iter()
            .map(Self::describe)
            .collect::<Result<Vec<_>, _>>()?;
        let mut pending = self.grants.lock().expect("local path grant store poisoned");
        if self.generation() != generation {
            return Err(AppError::NotAuthenticated);
        }
        pending.retain(|_, grant| {
            !matches!(grant, LocalPathGrant::SplitDownload(split) if !split.is_current())
        });
        if grants
            .iter()
            .any(|grant| matches!(grant, LocalPathGrant::SplitDownload(_)))
            && pending
                .values()
                .filter(|grant| matches!(grant, LocalPathGrant::SplitDownload(_)))
                .count()
                >= MAX_PREPARED_SPLIT_DOWNLOADS
        {
            return Err(AppError::LocalData);
        }
        if pending.len() + grants.len() > MAX_PENDING_GRANTS {
            return Err(AppError::InvalidInput("too many pending local path grants"));
        }
        pending.extend(
            selections
                .iter()
                .map(|selection| selection.grant_id.clone())
                .zip(grants),
        );
        Ok(selections)
    }

    pub fn discard_upload_batch(&self, ids: &[String]) {
        let mut pending = self.grants.lock().expect("local path grant store poisoned");
        for id in ids {
            if matches!(
                pending.get(id),
                Some(LocalPathGrant::Upload(_) | LocalPathGrant::UploadFolder(_))
            ) {
                pending.remove(id);
            }
        }
    }

    fn describe(grant: &LocalPathGrant) -> Result<LocalFileSelection, AppError> {
        let is_directory = matches!(grant, LocalPathGrant::UploadFolder(_));
        let path: &std::path::Path = match grant {
            LocalPathGrant::Upload(path)
            | LocalPathGrant::UploadFolder(path)
            | LocalPathGrant::Download(path)
            | LocalPathGrant::DownloadDirectory(path)
            | LocalPathGrant::SyncDirectory(path) => path,
            LocalPathGrant::SplitDownload(grant) => grant.target.as_path(),
        };
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .map(str::to_owned)
            .ok_or(AppError::InvalidInput("selected local file name"))?;
        let grant_id = uuid::Uuid::new_v4().to_string();
        let local_path = matches!(
            grant,
            LocalPathGrant::Download(_)
                | LocalPathGrant::SplitDownload(_)
                | LocalPathGrant::DownloadDirectory(_)
                | LocalPathGrant::SyncDirectory(_)
        )
        .then(|| path.to_string_lossy().into_owned());
        let file_size = matches!(grant, LocalPathGrant::Upload(_))
            .then(|| {
                std::fs::metadata(path)
                    .ok()
                    .filter(|metadata| metadata.is_file())
                    .map(|metadata| metadata.len())
            })
            .flatten();
        Ok(LocalFileSelection {
            grant_id,
            file_name,
            local_path,
            file_size,
            is_directory,
        })
    }

    pub fn take_upload(&self, grant_id: &str) -> Result<PathBuf, AppError> {
        match self.take(grant_id)? {
            LocalPathGrant::Upload(path) => Ok(path),
            _ => Err(AppError::InvalidInput("upload path grant")),
        }
    }

    pub fn take_upload_folder(&self, grant_id: &str) -> Result<PathBuf, AppError> {
        match self.take(grant_id)? {
            LocalPathGrant::UploadFolder(path) => Ok(path),
            _ => Err(AppError::InvalidInput("upload folder grant")),
        }
    }

    pub fn take_download(&self, grant_id: &str) -> Result<PathBuf, AppError> {
        match self.take(grant_id)? {
            LocalPathGrant::Download(path) => Ok(path),
            _ => Err(AppError::InvalidInput("download path grant")),
        }
    }

    pub fn take_split_download(&self, grant_id: &str) -> Result<SplitDownloadGrant, AppError> {
        match self.take(grant_id)? {
            LocalPathGrant::SplitDownload(grant) if grant.is_current() => Ok(*grant),
            _ => Err(AppError::InvalidInput("split download path grant")),
        }
    }

    pub fn take_download_directory(&self, grant_id: &str) -> Result<PathBuf, AppError> {
        match self.take(grant_id)? {
            LocalPathGrant::DownloadDirectory(path) => Ok(path),
            _ => Err(AppError::InvalidInput("download directory path grant")),
        }
    }

    pub fn take_sync_directory(&self, grant_id: &str) -> Result<PathBuf, AppError> {
        match self.take(grant_id)? {
            LocalPathGrant::SyncDirectory(path) => Ok(path),
            _ => Err(AppError::InvalidInput("sync directory path grant")),
        }
    }

    /// Files that handed-out but not yet started download grants will create, as
    /// [`crate::file_ops::local_path_key`]s.
    pub fn pending_download_targets(&self) -> HashSet<String> {
        self.grants
            .lock()
            .expect("local path grant store poisoned")
            .values()
            .filter_map(|grant| match grant {
                LocalPathGrant::Download(path) => Some(crate::file_ops::local_path_key(path)),
                LocalPathGrant::SplitDownload(grant) if grant.is_current() => {
                    Some(crate::file_ops::local_path_key(grant.target.as_path()))
                }
                _ => None,
            })
            .collect()
    }

    pub fn remember_download(&self, transfer_id: &str, path: PathBuf) -> Result<(), AppError> {
        validate_grant_id(transfer_id)?;
        let mut downloads = self
            .completed_downloads
            .lock()
            .expect("completed download store poisoned");
        if downloads.len() >= MAX_COMPLETED_DOWNLOADS {
            downloads.clear();
        }
        downloads.insert(transfer_id.to_owned(), path);
        Ok(())
    }

    pub fn completed_download(&self, transfer_id: &str) -> Result<PathBuf, AppError> {
        validate_grant_id(transfer_id)?;
        self.completed_downloads
            .lock()
            .expect("completed download store poisoned")
            .get(transfer_id)
            .cloned()
            .ok_or(AppError::NotFound)
    }

    fn take(&self, grant_id: &str) -> Result<LocalPathGrant, AppError> {
        validate_grant_id(grant_id)?;
        self.grants
            .lock()
            .expect("local path grant store poisoned")
            .remove(grant_id)
            .ok_or(AppError::InvalidInput("expired local path grant"))
    }

    pub fn clear(&self) {
        let mut grants = self.grants.lock().expect("local path grant store poisoned");
        self.generation.fetch_add(1, Ordering::Relaxed);
        grants.clear();
        self.completed_downloads
            .lock()
            .expect("completed download store poisoned")
            .clear();
    }
}

fn validate_grant_id(grant_id: &str) -> Result<(), AppError> {
    let parsed = uuid::Uuid::parse_str(grant_id)
        .map_err(|_| AppError::InvalidInput("local path grant id"))?;
    if parsed.is_nil() {
        return Err(AppError::InvalidInput("local path grant id"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::LocalAccessManager;

    #[test]
    fn grants_are_one_shot_and_direction_scoped() {
        let manager = LocalAccessManager::default();
        let selected = manager
            .grant_upload(PathBuf::from("C:\\files\\report.txt"))
            .expect("create upload grant");
        assert!(manager.take_download(&selected.grant_id).is_err());
        assert!(manager.take_upload(&selected.grant_id).is_err());

        let selected = manager
            .grant_download_directory(PathBuf::from("C:\\files\\reports"))
            .expect("create directory grant");
        assert!(manager.take_download(&selected.grant_id).is_err());
        assert!(manager.take_download_directory(&selected.grant_id).is_err());

        let selected = manager
            .grant_upload(PathBuf::from("C:\\files\\report.txt"))
            .expect("create upload grant");
        assert_eq!(
            manager.take_upload(&selected.grant_id).expect("use grant"),
            PathBuf::from("C:\\files\\report.txt")
        );
        assert!(manager.take_upload(&selected.grant_id).is_err());
    }

    #[test]
    fn upload_batches_keep_paths_private_and_end_when_the_session_changes() {
        let manager = LocalAccessManager::default();
        let generation = manager.generation();
        let file = PathBuf::from(r"C:\files\report.txt");
        let folder = PathBuf::from(r"C:\files\photos");
        let selections = manager
            .grant_upload_batch(vec![(file, false), (folder.clone(), true)], generation)
            .expect("create upload batch");
        assert!(selections.iter().all(|item| item.local_path.is_none()));
        assert!(manager.take_upload_folder(&selections[0].grant_id).is_err());
        assert!(selections[1].is_directory);
        assert_eq!(
            manager
                .take_upload_folder(&selections[1].grant_id)
                .expect("take folder grant"),
            folder
        );
        assert!(manager.take_upload_folder(&selections[1].grant_id).is_err());
        manager.clear();
        assert!(
            manager
                .grant_upload_batch(vec![(folder, true)], generation)
                .is_err()
        );
    }
}
