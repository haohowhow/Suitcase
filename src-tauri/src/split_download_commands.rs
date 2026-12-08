use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};

use futures_util::{StreamExt, stream};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Map, json};
use tauri::{AppHandle, State, ipc::Channel};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{
    AppState,
    commands::download_destination::download_target,
    error::{AppError, CommandError},
    file_ops::{MountId, RemoteName, RemotePath},
    koofr_api::{FileInfo, KoofrApi},
    local_access::{LocalFileSelection, SplitDownloadGrant},
    logging::AppLogger,
    metadata_cache::MetadataCache,
    settings::{CacheMode, DownloadConflictStrategy},
    transfer::{self, SplitPackageIdentity, TransferResult},
};

const MAX_PROBE_CONCURRENCY: usize = 4;
const MAX_PROBE_BATCH_SIZE: usize = 64;
const PROBE_RATE_LIMIT_COOLDOWN: Duration = Duration::from_secs(60);

pub(crate) struct SplitPackageProbes {
    current: Mutex<Option<(Uuid, CancellationToken)>>,
    slots: Semaphore,
    cooldowns: Mutex<HashMap<(String, String), Instant>>,
}

impl Default for SplitPackageProbes {
    fn default() -> Self {
        Self {
            current: Mutex::new(None),
            slots: Semaphore::new(MAX_PROBE_CONCURRENCY),
            cooldowns: Mutex::new(HashMap::new()),
        }
    }
}

impl SplitPackageProbes {
    fn begin(&self) -> Uuid {
        let id = Uuid::new_v4();
        let mut current = self
            .current
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some((_, previous)) = current.replace((id, CancellationToken::new())) {
            previous.cancel();
        }
        id
    }

    fn token(&self, id: Uuid) -> Result<CancellationToken, AppError> {
        self.current
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .as_ref()
            .filter(|(active_id, _)| *active_id == id)
            .map(|(_, token)| token.clone())
            .ok_or(AppError::Cancelled)
    }

    pub(crate) fn cancel(&self, id: Option<Uuid>) {
        let mut current = self
            .current
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if current
            .as_ref()
            .is_some_and(|(active_id, _)| id.is_none_or(|id| id == *active_id))
            && let Some((_, token)) = current.take()
        {
            token.cancel();
        }
    }

    fn is_rate_limited(&self, owner: &str, mount: &MountId) -> bool {
        let mut cooldowns = self
            .cooldowns
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        cooldowns.retain(|_, deadline| *deadline > Instant::now());
        cooldowns.contains_key(&(owner.to_owned(), mount.as_str().to_owned()))
    }

    fn record_rate_limit(&self, owner: &str, mount: &MountId) {
        let mut cooldowns = self
            .cooldowns
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        cooldowns.insert(
            (owner.to_owned(), mount.as_str().to_owned()),
            Instant::now() + PROBE_RATE_LIMIT_COOLDOWN,
        );
    }
}

#[derive(Deserialize)]
pub struct SplitProbeCandidate {
    path: String,
    modified: i64,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SplitProbeUpdate {
    Hint {
        path: String,
        name: String,
    },
    Confirmed {
        path: String,
        package: SplitPackageIdentity,
    },
    ClearHint {
        path: String,
    },
}

#[derive(Deserialize, Serialize)]
struct CachedProbe {
    modified: i64,
    package: Option<SplitPackageIdentity>,
}

#[tauri::command]
pub fn begin_split_package_scan(state: State<'_, AppState>) -> Uuid {
    state.split_package_probes.begin()
}

#[tauri::command]
pub fn cancel_split_package_scan(state: State<'_, AppState>, scan_id: Uuid) {
    state.split_package_probes.cancel(Some(scan_id));
}

#[tauri::command]
pub async fn scan_split_packages(
    state: State<'_, AppState>,
    scan_id: Uuid,
    mount_id: String,
    candidates: Vec<SplitProbeCandidate>,
    updates: Channel<SplitProbeUpdate>,
) -> Result<(), CommandError> {
    let cancel = state.split_package_probes.token(scan_id)?;
    let owner_id = transfer::current_owner(&state.api).await?;
    let mount_id = MountId::parse(mount_id)?;
    let (mode, ttl) = state.settings.cache_policy().await;
    let generation = state.cache.generation().await;
    let probe = ProbeScope {
        api: &state.api,
        cache: &state.cache,
        probes: &state.split_package_probes,
        logger: Some(&state.logger),
        owner_id: &owner_id,
        mount_id: &mount_id,
        mode,
        ttl,
        generation,
    };
    probe
        .scan(candidates, &cancel, |update| {
            let _ = updates.send(update);
        })
        .await
        .map_err(Into::into)
}

struct ProbeScope<'a> {
    api: &'a KoofrApi,
    cache: &'a MetadataCache,
    probes: &'a SplitPackageProbes,
    logger: Option<&'a AppLogger>,
    owner_id: &'a str,
    mount_id: &'a MountId,
    mode: CacheMode,
    ttl: u32,
    generation: u64,
}

impl ProbeScope<'_> {
    async fn scan(
        &self,
        candidates: Vec<SplitProbeCandidate>,
        cancel: &CancellationToken,
        emit: impl Fn(SplitProbeUpdate) + Sync,
    ) -> Result<(), AppError> {
        if candidates.len() > MAX_PROBE_BATCH_SIZE {
            return Err(AppError::InvalidInput("split probe batch size"));
        }
        let mut misses = Vec::new();
        for candidate in candidates {
            if cancel.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            let path = RemotePath::parse(candidate.path)?;
            path.require_non_root()?;
            let key = format!(
                "split-package:{}:{}:{}",
                self.owner_id,
                self.mount_id.as_str(),
                path.as_str()
            );
            let cached = self
                .cache
                .get::<CachedProbe>(&key, self.mode, self.ttl)
                .await;
            let changed = cached
                .as_ref()
                .is_some_and(|hit| hit.modified != candidate.modified);
            if let Some(hit) = cached.filter(|_| !changed) {
                if let Some(package) = hit.package {
                    emit(SplitProbeUpdate::Confirmed {
                        path: path.as_str().to_owned(),
                        package,
                    });
                }
            } else {
                misses.push((path, key, candidate.modified, changed));
            }
        }
        let has_misses = !misses.is_empty();
        if has_misses && self.probes.is_rate_limited(self.owner_id, self.mount_id) {
            return Err(AppError::RemoteStatus {
                status: StatusCode::TOO_MANY_REQUESTS,
            });
        }
        let mut failures = BTreeMap::<(&'static str, Option<u16>), u64>::new();
        let requests = stream::iter(misses.into_iter().map(|(path, key, modified, changed)| {
            let emit = &emit;
            async move { self.inspect(path, key, modified, changed, emit).await }
        }))
        .buffer_unordered(MAX_PROBE_CONCURRENCY);
        let completed = async {
            tokio::pin!(requests);
            loop {
                let result = tokio::select! {
                    biased;
                    () = cancel.cancelled() => break Err(AppError::Cancelled),
                    result = requests.next() => result,
                };
                match result {
                    None => break Ok(()),
                    Some(Ok(())) => {}
                    Some(Err(error)) => {
                        let status = match error {
                            AppError::RemoteStatus { status } => Some(status.as_u16()),
                            AppError::Forbidden => Some(403),
                            _ => None,
                        };
                        *failures.entry((error.log_code(), status)).or_default() += 1;
                        if status == Some(429) {
                            self.probes.record_rate_limit(self.owner_id, self.mount_id);
                            break Err(error);
                        }
                        if matches!(error, AppError::NotAuthenticated) {
                            break Err(error);
                        }
                    }
                }
            }
        }
        .await;
        if has_misses && self.mode == CacheMode::Disk {
            let _ = self.cache.flush_scan(self.generation).await;
        }
        if !failures.is_empty()
            && let Some(logger) = self.logger
        {
            let entries = failures.into_iter().map(|((code, status), count)| {
                json!({"errorCode": code, "httpStatus": status, "count": count})
            }).collect::<Vec<_>>();
            let fields = Map::from_iter([("failures".to_owned(), entries.into())]);
            if matches!(
                completed,
                Err(AppError::RemoteStatus {
                    status: StatusCode::TOO_MANY_REQUESTS
                })
            ) {
                logger.warn("network", "split_probe_rate_limited", None, fields);
            } else {
                logger.debug("network", "split_probe_failures", None, fields);
            }
        }
        completed
    }

    async fn inspect(
        &self,
        path: RemotePath,
        key: String,
        modified: i64,
        changed: bool,
        emit: &impl Fn(SplitProbeUpdate),
    ) -> Result<(), AppError> {
        let _permit = self
            .probes
            .slots
            .acquire()
            .await
            .map_err(|_| AppError::Cancelled)?;
        let listing_key = format!("files:{}:{}", self.mount_id.as_str(), path.as_str());
        let api = self.api;
        let cache = self.cache;
        let package = if !changed
            && let Some(files) = cache
                .get::<Vec<FileInfo>>(&listing_key, self.mode, self.ttl)
                .await
        {
            transfer::listed_split_package(api, self.mount_id, &path, &files)
                .await?
                .map(|(_, identity)| identity)
        } else if let Some((manifest, identity)) =
            transfer::probe_split_manifest(api, self.mount_id, &path).await?
        {
            emit(SplitProbeUpdate::Hint {
                path: path.as_str().to_owned(),
                name: identity.file_name.clone(),
            });
            let listed = api.list_files(self.mount_id, &path).await;
            let complete = listed
                .as_ref()
                .is_ok_and(|files| transfer::split_parts_match(&manifest, files));
            if !complete {
                emit(SplitProbeUpdate::ClearHint {
                    path: path.as_str().to_owned(),
                });
            }
            let files = listed?;
            if self.mode != CacheMode::Off {
                let _ = cache
                    .store(listing_key, &files, Some(self.generation))
                    .await;
            }
            complete.then_some(identity)
        } else {
            None
        };
        if self.mode != CacheMode::Off {
            let result = CachedProbe {
                modified,
                package: package.clone(),
            };
            let _ = cache.store(key, &result, Some(self.generation)).await;
        }
        if let Some(package) = package {
            emit(SplitProbeUpdate::Confirmed {
                path: path.as_str().to_owned(),
                package,
            });
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn prepare_split_download(
    state: State<'_, AppState>,
    mount_id: String,
    package_path: String,
    manifest_sha256: String,
    download_directory: String,
    conflict_strategy: Option<DownloadConflictStrategy>,
) -> Result<LocalFileSelection, CommandError> {
    let generation = state.local_access.generation();
    let owner_id = transfer::current_owner(&state.api).await?;
    let mount_id = MountId::parse(mount_id)?;
    let package_path = RemotePath::parse(package_path)?;
    package_path.require_non_root()?;
    let (manifest, package) =
        transfer::read_split_manifest(&state.api, &mount_id, &package_path).await?;
    if package.manifest_sha256 != manifest_sha256 {
        return Err(AppError::InvalidInput("split package changed").into());
    }
    let name = RemoteName::parse(package.file_name.clone())?;
    let target = download_target(
        &state,
        &name,
        PathBuf::from(download_directory),
        conflict_strategy,
    )
    .await?;
    state
        .local_access
        .grant_split_download(
            SplitDownloadGrant {
                target,
                owner_id,
                mount_id,
                package_path,
                package,
                manifest,
                prepared_at: Instant::now(),
            },
            generation,
        )
        .map_err(Into::into)
}

#[tauri::command]
pub async fn download_split_package(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    local_path_grant: String,
) -> Result<TransferResult, CommandError> {
    let grant = state.local_access.take_split_download(&local_path_grant)?;
    transfer::download_split_package(app, transfer_id, grant)
        .await
        .map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use httpmock::{Method::GET, MockServer};

    use super::*;

    #[tokio::test]
    async fn reuses_negative_probes_and_cached_listings_and_isolates_accounts() {
        let server = MockServer::start_async().await;
        let cold = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/content/api/v2/mounts/mount_1/files/get")
                    .query_param("path", "/Cold/manifest.json");
                then.status(404);
            })
            .await;
        let should_not_probe = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/content/api/v2/mounts/mount_1/files/get")
                    .query_param("path", "/Cached/manifest.json");
                then.status(404);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).unwrap();
        api.set_test_session("test-session").await;
        let cache = MetadataCache::load(PathBuf::new(), false);
        cache
            .select_account("first".to_owned(), CacheMode::Memory)
            .await
            .unwrap();
        cache
            .put(
                "files:mount_1:/Cached".to_owned(),
                &Vec::<FileInfo>::new(),
                CacheMode::Memory,
            )
            .await
            .unwrap();
        let mount = MountId::parse("mount_1".to_owned()).unwrap();
        let probes = SplitPackageProbes::default();
        let cancel = CancellationToken::new();
        let mut scope = ProbeScope {
            api: &api,
            cache: &cache,
            probes: &probes,
            logger: None,
            owner_id: "first",
            mount_id: &mount,
            mode: CacheMode::Memory,
            ttl: 10,
            generation: cache.generation().await,
        };
        let cold_candidate = |modified| SplitProbeCandidate {
            path: "/Cold".to_owned(),
            modified,
        };
        for _ in 0..2 {
            scope
                .scan(
                    vec![
                        cold_candidate(1),
                        SplitProbeCandidate {
                            path: "/Cached".to_owned(),
                            modified: 1,
                        },
                    ],
                    &cancel,
                    |_| panic!("ordinary directory"),
                )
                .await
                .unwrap();
        }
        cold.assert_calls_async(1).await;
        should_not_probe.assert_calls_async(0).await;

        scope
            .scan(vec![cold_candidate(2)], &cancel, |_| {})
            .await
            .unwrap();
        cold.assert_calls_async(2).await;
        cache
            .select_account("second".to_owned(), CacheMode::Memory)
            .await
            .unwrap();
        scope.owner_id = "second";
        scope.generation = cache.generation().await;
        scope
            .scan(vec![cold_candidate(2)], &cancel, |_| {})
            .await
            .unwrap();
        cold.assert_calls_async(3).await;
    }

    #[test]
    fn replacing_or_cancelling_a_scan_invalidates_only_the_matching_token() {
        let probes = SplitPackageProbes::default();
        let first = probes.begin();
        let first_token = probes.token(first).unwrap();
        let second = probes.begin();
        let second_token = probes.token(second).unwrap();
        assert!(first_token.is_cancelled());
        probes.cancel(Some(first));
        assert!(!second_token.is_cancelled());
        probes.cancel(Some(second));
        assert!(second_token.is_cancelled());
        assert!(probes.token(second).is_err());
    }

    #[tokio::test]
    async fn rate_limit_stops_remote_probes_for_that_account_and_mount() {
        let server = MockServer::start_async().await;
        let rejected = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/content/api/v2/mounts/mount_1/files/get")
                    .query_param("path", "/RateLimited/manifest.json");
                then.status(429);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).unwrap();
        api.set_test_session("test-session").await;
        let cache = MetadataCache::load(PathBuf::new(), false);
        let probes = SplitPackageProbes::default();
        let mount = MountId::parse("mount_1".to_owned()).unwrap();
        let scope = ProbeScope {
            api: &api,
            cache: &cache,
            probes: &probes,
            logger: None,
            owner_id: "first",
            mount_id: &mount,
            mode: CacheMode::Memory,
            ttl: 10,
            generation: cache.generation().await,
        };
        for _ in 0..2 {
            let result = scope
                .scan(
                    vec![SplitProbeCandidate {
                        path: "/RateLimited".to_owned(),
                        modified: 1,
                    }],
                    &CancellationToken::new(),
                    |_| {},
                )
                .await;
            assert!(matches!(
                result,
                Err(AppError::RemoteStatus {
                    status: StatusCode::TOO_MANY_REQUESTS
                })
            ));
        }
        rejected.assert_calls_async(1).await;
        assert!(!probes.is_rate_limited("second", &mount));
        assert!(!probes.is_rate_limited("first", &MountId::parse("mount_2".to_owned()).unwrap()));
    }
}
