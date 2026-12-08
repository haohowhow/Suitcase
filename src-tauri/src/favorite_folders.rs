//! Per-account shortcuts to cloud folders shown in the sidebar.
//!
//! Only display metadata is persisted here. Paths are validated before every
//! read/write and the store is keyed by Koofr's internal account scope, never by
//! an email address supplied by the WebView.

use std::{collections::BTreeMap, path::PathBuf, sync::Arc};

use serde::{Deserialize, Serialize};
use tauri::State;
use tokio::sync::{Mutex, RwLock};

use crate::{
    atomic_file::{read_json_or_quarantine, write_atomic_async},
    error::{AppError, CommandError},
    file_ops::{MountId, RemoteName, RemotePath},
    koofr_api::KoofrApi,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteFoldersResult {
    pub folders: Vec<FavoriteFolder>,
}

#[tauri::command]
pub async fn list_favorite_folders(
    state: State<'_, crate::AppState>,
) -> Result<FavoriteFoldersResult, CommandError> {
    let folders = state.favorite_folders.list(&state.api).await?;
    Ok(FavoriteFoldersResult { folders })
}

#[tauri::command]
pub async fn add_favorite_folder(
    state: State<'_, crate::AppState>,
    mount_id: String,
    path: String,
    name: String,
) -> Result<FavoriteFoldersResult, CommandError> {
    // Only expose directories that actually exist in this account. The stored
    // shortcut must not become a way to smuggle arbitrary paths into navigation.
    let mount = MountId::parse(mount_id.clone())?;
    let remote_path = RemotePath::parse(path.clone())?;
    let info = state.api.file_info(&mount, &remote_path).await?;
    if info.entry_type != "dir" {
        return Err(AppError::InvalidInput("favorite folder must be a directory").into());
    }
    let folders = state
        .favorite_folders
        .add(&state.api, mount_id, path, name)
        .await?;
    Ok(FavoriteFoldersResult { folders })
}

#[tauri::command]
pub async fn remove_favorite_folder(
    state: State<'_, crate::AppState>,
    mount_id: String,
    path: String,
) -> Result<FavoriteFoldersResult, CommandError> {
    let folders = state
        .favorite_folders
        .remove(&state.api, mount_id, path)
        .await?;
    Ok(FavoriteFoldersResult { folders })
}

const FAVORITES_VERSION: u8 = 1;
pub const FAVORITES_FILE_NAME: &str = "favorite-folders.json";
const MAX_FAVORITES: usize = 100;

/// A pinned cloud folder. The target may have been renamed or deleted since it
/// was pinned; navigation uses `list_files`, which reports that safe backend error.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteFolder {
    pub mount_id: MountId,
    pub path: RemotePath,
    pub name: String,
}

impl FavoriteFolder {
    fn validate(&self) -> Result<(), AppError> {
        MountId::parse(self.mount_id.as_str().to_owned())?;
        RemotePath::parse(self.path.as_str().to_owned())?;
        RemoteName::parse(self.name.clone())?;
        Ok(())
    }

    fn parse(mount_id: String, path: String, name: String) -> Result<Self, AppError> {
        Ok(Self {
            mount_id: MountId::parse(mount_id)?,
            path: RemotePath::parse(path)?,
            name: RemoteName::parse(name)?.as_str().to_owned(),
        })
    }

    fn key(&self) -> (&str, &str) {
        (self.mount_id.as_str(), self.path.as_str())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredFavorites {
    version: u8,
    #[serde(default)]
    accounts: BTreeMap<String, Vec<FavoriteFolder>>,
}

#[derive(Clone)]
pub struct FavoriteFolderStore {
    path: PathBuf,
    state: Arc<RwLock<StoredFavorites>>,
    persistence: Arc<Mutex<()>>,
}

impl FavoriteFolderStore {
    pub fn load(path: PathBuf) -> Self {
        let stored =
            read_json_or_quarantine::<StoredFavorites, _>(&path, "favorite folders", |value| {
                value.version == FAVORITES_VERSION
            })
            .map(|mut stored| {
                for favorites in stored.accounts.values_mut() {
                    favorites.retain(|folder| folder.validate().is_ok());
                    favorites.sort_by_key(|folder| {
                        (
                            folder.mount_id.as_str().to_owned(),
                            folder.path.as_str().to_owned(),
                        )
                    });
                    favorites.dedup_by(|left, right| left.key() == right.key());
                    favorites.truncate(MAX_FAVORITES);
                }
                stored.accounts.retain(|_, favorites| !favorites.is_empty());
                stored
            })
            .unwrap_or_else(|| StoredFavorites {
                version: FAVORITES_VERSION,
                accounts: BTreeMap::new(),
            });
        Self {
            path,
            state: Arc::new(RwLock::new(stored)),
            persistence: Arc::new(Mutex::new(())),
        }
    }

    pub async fn list(&self, api: &KoofrApi) -> Result<Vec<FavoriteFolder>, AppError> {
        let owner = api.recovery_scope().await?;
        Ok(self
            .state
            .read()
            .await
            .accounts
            .get(&owner)
            .cloned()
            .unwrap_or_default())
    }

    async fn update_for_account(
        &self,
        owner: &str,
        update: impl FnOnce(&mut Vec<FavoriteFolder>) -> Result<bool, AppError>,
    ) -> Result<Vec<FavoriteFolder>, AppError> {
        // Serialise updates through disk persistence so concurrent clicks cannot
        // lose each other's changes or publish a stale in-memory snapshot.
        let _persistence = self.persistence.lock().await;
        let mut state = self.state.write().await;
        let mut updated = state.clone();
        let favorites = updated.accounts.entry(owner.to_owned()).or_default();
        if !update(favorites)? {
            return Ok(favorites.clone());
        }
        let result = favorites.clone();
        self.persist(&updated).await?;
        *state = updated;
        Ok(result)
    }

    #[cfg(test)]
    fn insert_for_account(&self, owner: &str, favorites: Vec<FavoriteFolder>) {
        let mut state = self
            .state
            .try_write()
            .expect("test store state is not concurrently borrowed");
        let mut updated = state.clone();
        updated.accounts.insert(owner.to_owned(), favorites);
        *state = updated;
    }

    pub async fn add(
        &self,
        api: &KoofrApi,
        mount_id: String,
        path: String,
        name: String,
    ) -> Result<Vec<FavoriteFolder>, AppError> {
        let favorite = FavoriteFolder::parse(mount_id, path, name)?;
        let owner = api.recovery_scope().await?;
        self.update_for_account(&owner, |favorites| {
            let key = favorite.key();
            if favorites.iter().any(|item| item.key() == key) {
                return Ok(false);
            }
            if favorites.len() >= MAX_FAVORITES {
                return Err(AppError::InvalidInput("favorite folder limit"));
            }
            favorites.push(favorite);
            Ok(true)
        })
        .await
    }

    pub async fn remove(
        &self,
        api: &KoofrApi,
        mount_id: String,
        path: String,
    ) -> Result<Vec<FavoriteFolder>, AppError> {
        let mount_id = MountId::parse(mount_id)?;
        let path = RemotePath::parse(path)?;
        let owner = api.recovery_scope().await?;
        self.update_for_account(&owner, |favorites| {
            let previous = favorites.len();
            favorites.retain(|item| item.mount_id != mount_id || item.path != path);
            Ok(favorites.len() != previous)
        })
        .await
    }

    async fn persist(&self, state: &StoredFavorites) -> Result<(), AppError> {
        let payload = serde_json::to_vec_pretty(state).map_err(|_| AppError::LocalData)?;
        write_atomic_async(self.path.clone(), payload)
            .await
            .map_err(|_| AppError::LocalData)
    }
}

#[cfg(test)]
mod tests {
    use super::{FavoriteFolder, FavoriteFolderStore, StoredFavorites};
    use crate::error::AppError;

    #[test]
    fn validates_paths_and_display_names() {
        assert!(
            FavoriteFolder::parse(
                "mount-1".to_owned(),
                "/Reports/2026".to_owned(),
                "2026".to_owned(),
            )
            .is_ok()
        );
        for (path, name) in [
            ("/Reports/../private", "private"),
            ("/Reports//private", "private"),
            ("/Reports/", "Reports"),
            ("Reports", "Reports"),
            ("/Reports", "Trusted/name"),
            ("/Reports", ""),
        ] {
            assert!(matches!(
                FavoriteFolder::parse("mount-1".to_owned(), path.to_owned(), name.to_owned()),
                Err(AppError::InvalidInput(_))
            ));
        }
    }

    #[tokio::test]
    async fn rejects_invalid_and_duplicate_persisted_favorites() {
        let mut stored = StoredFavorites {
            version: super::FAVORITES_VERSION,
            accounts: Default::default(),
        };
        stored.accounts.insert(
            "owner-a".to_owned(),
            vec![
                FavoriteFolder::parse(
                    "mount-1".to_owned(),
                    "/Reports".to_owned(),
                    "Reports".to_owned(),
                )
                .unwrap(),
                FavoriteFolder::parse(
                    "mount-1".to_owned(),
                    "/Reports".to_owned(),
                    "Reports".to_owned(),
                )
                .unwrap(),
            ],
        );
        stored.accounts.insert(
            "owner-b".to_owned(),
            vec![FavoriteFolder {
                mount_id: crate::file_ops::MountId::parse("mount-1".to_owned()).unwrap(),
                path: crate::file_ops::RemotePath::parse("/Reports".to_owned()).unwrap(),
                name: "bad/name".to_owned(),
            }],
        );
        let directory = std::env::temp_dir().join(format!(
            "suitcase-favorites-invalid-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join(super::FAVORITES_FILE_NAME);
        std::fs::write(&path, serde_json::to_vec(&stored).unwrap()).unwrap();
        let store = FavoriteFolderStore::load(path);
        let state = store.state.read().await;
        assert_eq!(state.accounts["owner-a"].len(), 1);
        assert!(!state.accounts.contains_key("owner-b"));
        drop(state);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn keeps_favorites_isolated_by_account_and_updates_atomically() {
        let directory =
            std::env::temp_dir().join(format!("suitcase-favorites-{}", uuid::Uuid::new_v4()));
        let path = directory.join(super::FAVORITES_FILE_NAME);
        let mut initial = StoredFavorites {
            version: super::FAVORITES_VERSION,
            accounts: Default::default(),
        };
        initial.accounts.insert(
            "owner-a".to_owned(),
            vec![
                FavoriteFolder::parse(
                    "mount-1".to_owned(),
                    "/Reports".to_owned(),
                    "Reports".to_owned(),
                )
                .unwrap(),
            ],
        );
        let payload = serde_json::to_vec(&initial).unwrap();
        crate::atomic_file::write_atomic(&path, &payload).unwrap();
        let store = FavoriteFolderStore::load(path.clone());
        assert_eq!(store.state.read().await.accounts["owner-a"].len(), 1);
        assert!(!store.state.read().await.accounts.contains_key("owner-b"));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn updates_only_the_requested_account_and_survives_reload() {
        let directory = std::env::temp_dir().join(format!(
            "suitcase-favorites-updates-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join(super::FAVORITES_FILE_NAME);
        let store = FavoriteFolderStore::load(path.clone());
        let original = FavoriteFolder::parse(
            "mount-1".to_owned(),
            "/Reports".to_owned(),
            "Reports".to_owned(),
        )
        .unwrap();
        store.insert_for_account(
            "owner-a",
            vec![
                original.clone(),
                FavoriteFolder::parse(
                    "mount-1".to_owned(),
                    "/Archive".to_owned(),
                    "Archive".to_owned(),
                )
                .unwrap(),
            ],
        );
        store.insert_for_account("owner-b", vec![original.clone()]);

        let added = store.state.read().await.accounts["owner-a"].clone();
        assert_eq!(added.len(), 2);
        assert_eq!(store.state.read().await.accounts["owner-b"], vec![original]);

        let removed = store
            .update_for_account("owner-a", |favorites| {
                let previous = favorites.len();
                favorites.retain(|folder| folder.path.as_str() != "/Reports");
                Ok(favorites.len() != previous)
            })
            .await
            .unwrap();
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].path.as_str(), "/Archive");

        let reloaded = FavoriteFolderStore::load(path);
        let state = reloaded.state.read().await;
        assert_eq!(state.accounts["owner-a"], removed);
        assert_eq!(state.accounts["owner-b"].len(), 1);
        drop(state);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn quarantines_broken_state_instead_of_overwriting_it() {
        let directory = std::env::temp_dir().join(format!(
            "suitcase-favorites-corrupt-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join(super::FAVORITES_FILE_NAME);
        std::fs::write(&path, b"{ broken").unwrap();
        let store = FavoriteFolderStore::load(path.clone());
        assert!(store.state.read().await.accounts.is_empty());
        let names = std::fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert!(
            names
                .iter()
                .any(|name| name.starts_with("favorite-folders.json.corrupt-"))
        );
        std::fs::remove_dir_all(directory).unwrap();
    }
}
