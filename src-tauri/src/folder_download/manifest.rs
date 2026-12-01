use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::PathBuf,
};

use tokio_util::sync::CancellationToken;

use crate::{
    error::AppError,
    file_ops::{MountId, RemoteName, RemotePath},
    koofr_api::{FileInfo, KoofrApi},
    transfer::{
        MANIFEST_NAME, README_NAME, RESTORE_CMD_NAME, RESTORE_SH_NAME, SHA256SUMS_NAME,
        SplitPackageIdentity, listed_split_package,
    },
};

use super::allocate_local_segment;

const PACKAGE_SUPPORT_FILES: [&str; 5] = [
    MANIFEST_NAME,
    SHA256SUMS_NAME,
    README_NAME,
    RESTORE_CMD_NAME,
    RESTORE_SH_NAME,
];

#[derive(Default)]
pub(super) struct FolderManifest {
    pub directories: Vec<PathBuf>,
    pub files: Vec<FolderManifestFile>,
    pub total_bytes: u64,
}

pub(super) struct FolderManifestFile {
    pub remote_path: RemotePath,
    pub relative_path: PathBuf,
    pub size: u64,
    pub source: FolderSource,
}

pub(super) enum FolderSource {
    File(String),
    Split(SplitPackageIdentity),
}

pub(super) struct FolderScan(HashMap<String, ScannedDirectory>);

struct ScannedDirectory {
    entries: Vec<FileInfo>,
    package: Option<ScannedPackage>,
}

struct ScannedPackage {
    identity: SplitPackageIdentity,
    part_names: HashSet<String>,
}

pub(super) async fn scan_folder(
    api: &KoofrApi,
    mount_id: &MountId,
    root: &RemotePath,
    cancel: &CancellationToken,
    detect_packages: bool,
) -> Result<FolderScan, AppError> {
    let mut queue = VecDeque::from([root.clone()]);
    let mut scanned = HashMap::new();
    while let Some(directory) = queue.pop_front() {
        let entries = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(AppError::Cancelled),
            result = api.list_files(mount_id, &directory) => result?,
        };
        for entry in &entries {
            if is_directory(entry) {
                queue.push_back(RemotePath::parse(entry.path.clone())?);
            }
        }
        let package = if detect_packages && directory != *root {
            let detected = tokio::select! {
                biased;
                () = cancel.cancelled() => return Err(AppError::Cancelled),
                result = listed_split_package(api, mount_id, &directory, &entries) => result?,
            };
            detected.map(|(manifest, identity)| ScannedPackage {
                identity,
                part_names: manifest.parts.iter().map(|part| part.file_name()).collect(),
            })
        } else {
            None
        };
        scanned.insert(
            directory.as_str().to_owned(),
            ScannedDirectory { entries, package },
        );
    }
    Ok(FolderScan(scanned))
}

impl FolderScan {
    pub fn package_count(&self) -> usize {
        self.0
            .values()
            .filter(|node| node.package.is_some())
            .count()
    }

    pub fn into_manifest(
        mut self,
        root: RemotePath,
        restore: bool,
    ) -> Result<FolderManifest, AppError> {
        let mut manifest = FolderManifest::default();
        let mut queue = VecDeque::from([(root, PathBuf::new())]);
        while let Some((directory, relative_directory)) = queue.pop_front() {
            let mut node = self
                .0
                .remove(directory.as_str())
                .ok_or(AppError::IncompleteTransfer)?;
            node.entries
                .sort_by_cached_key(|entry| (entry.name.to_lowercase(), entry.name.clone()));
            let mut used_names = HashSet::new();
            let mut restored = Vec::new();
            for entry in node.entries {
                let name = RemoteName::parse(entry.name)?;
                let remote_path = directory.join(&name)?;
                let mut keep_directory = true;
                if restore && matches!(entry.entry_type.as_str(), "dir" | "folder") {
                    let child = self
                        .0
                        .get_mut(remote_path.as_str())
                        .ok_or(AppError::IncompleteTransfer)?;
                    if let Some(package) = child.package.take() {
                        child.entries.retain(|file| {
                            file.entry_type != "file"
                                || !(package.part_names.contains(&file.name)
                                    || PACKAGE_SUPPORT_FILES.contains(&file.name.as_str()))
                        });
                        keep_directory = !child.entries.is_empty();
                        restored.push((remote_path.clone(), package.identity));
                    }
                }
                if !keep_directory {
                    continue;
                }
                let relative_path =
                    relative_directory.join(allocate_local_segment(&name, &mut used_names));
                match entry.entry_type.as_str() {
                    "dir" | "folder" => {
                        manifest.directories.push(relative_path.clone());
                        queue.push_back((remote_path, relative_path));
                    }
                    "file" => manifest.add_file(FolderManifestFile {
                        remote_path,
                        relative_path,
                        size: u64::try_from(entry.size)
                            .map_err(|_| AppError::InvalidInput("remote file size"))?,
                        source: FolderSource::File(entry.hash),
                    })?,
                    _ => return Err(AppError::InvalidInput("remote entry type")),
                }
            }
            // Existing siblings keep their names. A restored file takes the next free name.
            for (remote_path, identity) in restored {
                let name = RemoteName::parse(identity.file_name.clone())?;
                let relative_path =
                    relative_directory.join(allocate_local_segment(&name, &mut used_names));
                manifest.add_file(FolderManifestFile {
                    remote_path,
                    relative_path,
                    size: identity.total_bytes,
                    source: FolderSource::Split(identity),
                })?;
            }
        }
        Ok(manifest)
    }
}

impl FolderManifest {
    fn add_file(&mut self, file: FolderManifestFile) -> Result<(), AppError> {
        self.total_bytes = self
            .total_bytes
            .checked_add(file.size)
            .ok_or(AppError::InvalidInput("folder download size"))?;
        self.files.push(file);
        Ok(())
    }
}

fn is_directory(entry: &FileInfo) -> bool {
    matches!(entry.entry_type.as_str(), "dir" | "folder")
}
