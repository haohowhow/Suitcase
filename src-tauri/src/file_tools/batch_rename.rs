use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::{Duration, Instant},
};

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{State, ipc::Channel};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{
    CommandResult, FileTools, available_mounts, is_vault_path, lock, split_part,
    split_support_file, within,
};
use crate::{
    AppState,
    error::{AppError, CommandError},
    file_ops::{MountId, RemoteName, RemotePath},
    koofr_api::{FileInfo, KoofrApi, VaultRepo},
};

const MAX_BATCH_RENAME_ITEMS: usize = 2000;
const BATCH_RENAME_CONCURRENCY: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BatchRenameProtectedReason {
    Vault,
    SplitPackage,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameSourceEntry {
    pub name: String,
    pub path: RemotePath,
    pub directory: bool,
    pub size: u64,
    pub modified: Option<i64>,
    pub content_type: String,
    pub protected_reason: Option<BatchRenameProtectedReason>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameListing {
    pub mount_id: String,
    pub path: RemotePath,
    pub folder_protected_reason: Option<BatchRenameProtectedReason>,
    pub entries: Vec<BatchRenameSourceEntry>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameRequestItem {
    pub old_path: String,
    pub new_name: String,
    pub expected_modified: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameProgress {
    pub completed: usize,
    pub total: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BatchRenameItemStatus {
    Renamed,
    Skipped,
    Failed,
    Cancelled,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameOutcome {
    pub old_path: String,
    pub new_path: String,
    pub status: BatchRenameItemStatus,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub recovery_paths: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameReport {
    pub total: usize,
    pub renamed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub cancelled: usize,
    pub items: Vec<BatchRenameOutcome>,
}

struct BatchRenameGuard<'a> {
    tools: &'a FileTools,
    id: Uuid,
    _session: tokio::sync::MutexGuard<'a, ()>,
}

impl Drop for BatchRenameGuard<'_> {
    fn drop(&mut self) {
        let mut registry = lock(&self.tools.registry);
        if registry
            .batch_rename
            .as_ref()
            .is_some_and(|(current, _)| *current == self.id)
        {
            registry.batch_rename = None;
        }
    }
}

fn start_batch_rename(
    tools: &FileTools,
    id: Uuid,
) -> Result<(BatchRenameGuard<'_>, CancellationToken), AppError> {
    let mut registry = lock(&tools.registry);
    if registry.account_changes != 0 {
        return Err(AppError::Cancelled);
    }
    if registry.batch_rename.is_some() {
        return Err(AppError::Conflict);
    }
    let session = tools
        .rename_session
        .try_lock()
        .map_err(|_| AppError::Conflict)?;
    let cancel = CancellationToken::new();
    registry.batch_rename = Some((id, cancel.clone()));
    Ok((
        BatchRenameGuard {
            tools,
            id,
            _session: session,
        },
        cancel,
    ))
}

fn is_vault_protected(repos: &[VaultRepo], mount: &MountId, path: &RemotePath) -> bool {
    if is_vault_path(repos, mount, path) {
        return true;
    }
    let target_lower = path.as_str().to_lowercase();
    repos.iter().any(|repo| {
        repo.mount_id == mount.as_str() && within(&repo.path.to_lowercase(), &target_lower)
    })
}

#[tauri::command]
pub async fn file_tools_rename_list(
    state: State<'_, AppState>,
    mount_id: String,
    path: String,
    refresh: Option<bool>,
) -> CommandResult<BatchRenameListing> {
    if !state.api.session_info().await.authenticated {
        return Err(AppError::NotAuthenticated.into());
    }
    let mount_id = MountId::parse(mount_id)?;
    let path = RemotePath::parse(path)?;
    let refresh = refresh.unwrap_or(false);

    let (mounts_res, vaults_res) =
        tokio::join!(available_mounts(&state.api), state.api.list_vault_repos());
    let mounts = mounts_res?.mounts;
    let mount = mounts
        .iter()
        .find(|item| item.id == mount_id.as_str())
        .ok_or(AppError::NotFound)?;
    if !mount.online {
        return Err(AppError::Forbidden.into());
    }

    let vaults = vaults_res.ok();
    let vault_check_unavailable = mount.primary && vaults.is_none();

    let cache_key = format!("files:{}:{}", mount_id.as_str(), path.as_str());
    let (mode, ttl) = state.settings.cache_policy().await;
    let files = if !refresh
        && let Some(cached) = state
            .cache
            .get::<Vec<FileInfo>>(&cache_key, mode, ttl)
            .await
    {
        cached
    } else {
        let fetched = state.api.list_files(&mount_id, &path).await?;
        let _ = state.cache.put(cache_key, &fetched, mode).await;
        fetched
    };

    let folder_vault_protected = vault_check_unavailable
        || vaults
            .as_deref()
            .is_some_and(|repos| is_vault_path(repos, &mount_id, &path));
    let folder_is_split_pkg = files
        .iter()
        .any(|file| split_part(&file.name.to_ascii_lowercase()));

    let folder_protected_reason = if folder_vault_protected {
        Some(BatchRenameProtectedReason::Vault)
    } else if folder_is_split_pkg {
        Some(BatchRenameProtectedReason::SplitPackage)
    } else {
        None
    };

    let mut entries = Vec::with_capacity(files.len());
    for file in files {
        let Ok(name) = RemoteName::parse(file.name.clone()) else {
            continue;
        };
        let Ok(entry_path) = path.join(&name) else {
            continue;
        };
        let directory = matches!(file.entry_type.as_str(), "dir" | "folder");
        let lower_name = file.name.to_ascii_lowercase();
        let entry_vault_protected = folder_vault_protected
            || vaults
                .as_deref()
                .is_some_and(|repos| is_vault_protected(repos, &mount_id, &entry_path));
        let entry_split_protected = !directory
            && (split_part(&lower_name)
                || (folder_is_split_pkg && split_support_file(&lower_name)));

        let protected_reason = if entry_vault_protected {
            Some(BatchRenameProtectedReason::Vault)
        } else if entry_split_protected {
            Some(BatchRenameProtectedReason::SplitPackage)
        } else {
            None
        };

        entries.push(BatchRenameSourceEntry {
            name: file.name,
            path: entry_path,
            directory,
            size: u64::try_from(file.size).unwrap_or(0),
            modified: super::insights::modified_millis(file.modified),
            content_type: file.content_type,
            protected_reason,
        });
    }

    Ok(BatchRenameListing {
        mount_id: mount_id.as_str().to_owned(),
        path,
        folder_protected_reason,
        entries,
    })
}

#[derive(Clone, Debug)]
struct PlannedRename {
    outcome_index: usize,
    old_path: RemotePath,
    new_path: RemotePath,
    old_lower: String,
    new_lower: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum RenameComponent {
    Single(usize),
    CaseOnly(usize),
    Chain(Vec<usize>),
    Cycle(Vec<usize>),
}

/// Decomposes a collision-free rename graph (every vertex has in-degree <= 1
/// and out-degree <= 1) into independent singles, case-only temp hops, DAG
/// chains (executed tail-first without temps), and cycles (broken by a single
/// temp hop).
fn plan_rename_components(ops: &[PlannedRename]) -> Vec<RenameComponent> {
    let mut old_index_by_lower: HashMap<&str, usize> = HashMap::with_capacity(ops.len());
    for (idx, op) in ops.iter().enumerate() {
        old_index_by_lower.insert(op.old_lower.as_str(), idx);
    }

    // `next[i] = Some(j)` means item `i`'s target name currently holds item `j`.
    let mut next: Vec<Option<usize>> = vec![None; ops.len()];
    let mut has_prev = vec![false; ops.len()];
    for (idx, op) in ops.iter().enumerate() {
        if let Some(&target_idx) = old_index_by_lower.get(op.new_lower.as_str()) {
            next[idx] = Some(target_idx);
            if target_idx != idx {
                has_prev[target_idx] = true;
            }
        }
    }

    let mut visited = vec![false; ops.len()];
    let mut components = Vec::new();

    // Pass 1: self-loops (case-only renames) and path heads (`!has_prev`).
    for start in 0..ops.len() {
        if visited[start] {
            continue;
        }
        if next[start] == Some(start) {
            visited[start] = true;
            components.push(RenameComponent::CaseOnly(start));
            continue;
        }
        if has_prev[start] {
            continue;
        }
        let mut chain = Vec::new();
        let mut curr = Some(start);
        while let Some(node) = curr {
            if visited[node] {
                break;
            }
            visited[node] = true;
            chain.push(node);
            curr = next[node];
        }
        if chain.len() == 1 {
            components.push(RenameComponent::Single(chain[0]));
        } else if chain.len() > 1 {
            components.push(RenameComponent::Chain(chain));
        }
    }

    // Pass 2: remaining unvisited nodes must belong to disjoint directed cycles.
    for start in 0..ops.len() {
        if visited[start] {
            continue;
        }
        let mut cycle = Vec::new();
        let mut curr = Some(start);
        while let Some(node) = curr {
            if visited[node] {
                break;
            }
            visited[node] = true;
            cycle.push(node);
            curr = next[node];
        }
        if cycle.len() == 1 {
            components.push(RenameComponent::CaseOnly(cycle[0]));
        } else if cycle.len() > 1 {
            components.push(RenameComponent::Cycle(cycle));
        }
    }

    components
}

fn unique_temp_path(
    parent: &RemotePath,
    used_lower: &Mutex<HashSet<String>>,
) -> Result<RemotePath, AppError> {
    let mut used = lock(used_lower);
    for _ in 0..16 {
        let name = format!(".suitcase-rename-{}", Uuid::new_v4().simple());
        let lower = name.to_ascii_lowercase();
        if used.insert(lower) {
            let parsed = RemoteName::parse(name)?;
            return parent.join(&parsed);
        }
    }
    Err(AppError::Conflict)
}

fn outcome_from_error(
    old_path: &RemotePath,
    new_path: &RemotePath,
    err: AppError,
) -> BatchRenameOutcome {
    failed_outcome(old_path, new_path, &CommandError::from(err))
}

fn failed_outcome(
    old_path: &RemotePath,
    new_path: &RemotePath,
    error: &CommandError,
) -> BatchRenameOutcome {
    BatchRenameOutcome {
        old_path: old_path.as_str().to_owned(),
        new_path: new_path.as_str().to_owned(),
        status: BatchRenameItemStatus::Failed,
        error_code: Some(error.code.to_owned()),
        error_message: Some(error.message.to_owned()),
        recovery_paths: Vec::new(),
    }
}

fn outcome_ok(
    old_path: &RemotePath,
    new_path: &RemotePath,
    status: BatchRenameItemStatus,
) -> BatchRenameOutcome {
    BatchRenameOutcome {
        old_path: old_path.as_str().to_owned(),
        new_path: new_path.as_str().to_owned(),
        status,
        error_code: None,
        error_message: None,
        recovery_paths: Vec::new(),
    }
}

fn move_result_may_be_uncertain(error: &AppError) -> bool {
    error.is_network()
        || matches!(error, AppError::RemoteStatus { status } if status.is_server_error())
}

async fn execute_component(
    api: &KoofrApi,
    mount_id: &MountId,
    parent: &RemotePath,
    ops: &[PlannedRename],
    component: RenameComponent,
    used_lower: &Mutex<HashSet<String>>,
    cancel: &CancellationToken,
) -> Vec<(usize, BatchRenameOutcome)> {
    let indices: Vec<usize> = match &component {
        RenameComponent::Single(idx) | RenameComponent::CaseOnly(idx) => vec![*idx],
        RenameComponent::Chain(list) | RenameComponent::Cycle(list) => list.clone(),
    };

    if cancel.is_cancelled() {
        return indices
            .into_iter()
            .map(|idx| {
                let op = &ops[idx];
                (
                    op.outcome_index,
                    outcome_ok(&op.old_path, &op.new_path, BatchRenameItemStatus::Cancelled),
                )
            })
            .collect();
    }

    match component {
        RenameComponent::Single(idx) => {
            let op = &ops[idx];
            let outcome = match api
                .move_to(mount_id, &op.old_path, mount_id, &op.new_path)
                .await
            {
                Ok(()) => outcome_ok(&op.old_path, &op.new_path, BatchRenameItemStatus::Renamed),
                Err(err) => outcome_from_error(&op.old_path, &op.new_path, err),
            };
            vec![(op.outcome_index, outcome)]
        }
        RenameComponent::Chain(chain) => {
            // Execute strictly in reverse order (tail -> head) so every target slot is free.
            let mut results = Vec::with_capacity(chain.len());
            let mut failed_err: Option<AppError> = None;
            for idx in chain.into_iter().rev() {
                let op = &ops[idx];
                if cancel.is_cancelled() {
                    results.push((
                        op.outcome_index,
                        outcome_ok(&op.old_path, &op.new_path, BatchRenameItemStatus::Cancelled),
                    ));
                    continue;
                }
                if let Some(err_ref) = failed_err.as_ref() {
                    let propagated = match err_ref {
                        AppError::Conflict => AppError::Conflict,
                        AppError::Forbidden => AppError::Forbidden,
                        AppError::NotFound => AppError::NotFound,
                        _ => AppError::Conflict,
                    };
                    results.push((
                        op.outcome_index,
                        outcome_from_error(&op.old_path, &op.new_path, propagated),
                    ));
                    continue;
                }
                match api
                    .move_to(mount_id, &op.old_path, mount_id, &op.new_path)
                    .await
                {
                    Ok(()) => results.push((
                        op.outcome_index,
                        outcome_ok(&op.old_path, &op.new_path, BatchRenameItemStatus::Renamed),
                    )),
                    Err(err) => {
                        let code_marker = match &err {
                            AppError::Forbidden => AppError::Forbidden,
                            AppError::NotFound => AppError::NotFound,
                            _ => AppError::Conflict,
                        };
                        failed_err = Some(code_marker);
                        results.push((
                            op.outcome_index,
                            outcome_from_error(&op.old_path, &op.new_path, err),
                        ));
                    }
                }
            }
            results
        }
        RenameComponent::CaseOnly(_) | RenameComponent::Cycle(_) => {
            let temp = match unique_temp_path(parent, used_lower) {
                Ok(path) => path,
                Err(err) => {
                    let error = CommandError::from(err);
                    return indices
                        .iter()
                        .map(|&idx| {
                            let op = &ops[idx];
                            (
                                op.outcome_index,
                                failed_outcome(&op.old_path, &op.new_path, &error),
                            )
                        })
                        .collect();
                }
            };
            let head_index = indices[0];
            let head = &ops[head_index];
            let moves = std::iter::once((head_index, &head.old_path, &temp))
                .chain(indices[1..].iter().rev().map(|&idx| {
                    let op = &ops[idx];
                    (idx, &op.old_path, &op.new_path)
                }))
                .chain(std::iter::once((head_index, &temp, &head.new_path)));
            let mut completed = Vec::with_capacity(indices.len() + 1);
            let mut locations = HashMap::new();
            let mut failure = None;
            let mut uncertain_move = None;
            for (idx, from, to) in moves {
                if cancel.is_cancelled() {
                    failure = Some(AppError::Cancelled);
                    break;
                }
                match api.move_to(mount_id, from, mount_id, to).await {
                    Ok(()) => {
                        completed.push((idx, from, to));
                        locations.insert(idx, to);
                    }
                    Err(err) => {
                        if move_result_may_be_uncertain(&err) {
                            uncertain_move = Some((idx, from, to));
                        }
                        failure = Some(err);
                        break;
                    }
                }
            }
            let Some(failure) = failure else {
                return indices
                    .iter()
                    .map(|&idx| {
                        let op = &ops[idx];
                        (
                            op.outcome_index,
                            outcome_ok(&op.old_path, &op.new_path, BatchRenameItemStatus::Renamed),
                        )
                    })
                    .collect();
            };

            // An unacknowledged move can still complete after a timeout.
            // Leave its component alone and report the paths to check.
            let mut rollback_error = None;
            if uncertain_move.is_none() {
                for (idx, from, to) in completed.into_iter().rev() {
                    match api.move_to(mount_id, to, mount_id, from).await {
                        Ok(()) => {
                            locations.insert(idx, from);
                        }
                        Err(err) => {
                            if move_result_may_be_uncertain(&err) {
                                uncertain_move = Some((idx, to, from));
                            }
                            rollback_error = Some(err);
                            break;
                        }
                    }
                }
            }

            let recovery_needed = rollback_error.is_some() || uncertain_move.is_some();
            let live_paths = if recovery_needed {
                api.list_files(mount_id, parent).await.ok().map(|files| {
                    files
                        .into_iter()
                        .map(|file| file.path)
                        .collect::<HashSet<_>>()
                })
            } else {
                None
            };
            let cancelled = matches!(failure, AppError::Cancelled);
            let error = CommandError::from(rollback_error.unwrap_or(failure));
            indices
                .iter()
                .map(|&idx| {
                    let op = &ops[idx];
                    let current = locations.get(&idx).copied().unwrap_or(&op.old_path);
                    let uncertain_target = uncertain_move
                        .filter(|(moved, _, _)| *moved == idx)
                        .map(|(_, _, to)| to);
                    let mut outcome =
                        if cancelled && current == &op.old_path && uncertain_target.is_none() {
                            outcome_ok(&op.old_path, &op.new_path, BatchRenameItemStatus::Cancelled)
                        } else {
                            failed_outcome(&op.old_path, &op.new_path, &error)
                        };
                    if current != &op.old_path || uncertain_target.is_some() {
                        let candidates: Vec<_> = std::iter::once(current)
                            .chain(uncertain_target)
                            .map(|path| path.as_str().to_owned())
                            .collect();
                        let observed: Vec<_> = candidates
                            .iter()
                            .filter(|path| {
                                live_paths
                                    .as_ref()
                                    .is_some_and(|paths| paths.contains(*path))
                            })
                            .cloned()
                            .collect();
                        outcome.recovery_paths = if observed.is_empty() {
                            candidates
                        } else {
                            observed
                        };
                    }
                    (op.outcome_index, outcome)
                })
                .collect()
        }
    }
}

pub(super) async fn execute_batch_rename_inner(
    api: &KoofrApi,
    mount_id: MountId,
    parent: RemotePath,
    items: Vec<BatchRenameRequestItem>,
    cancel: CancellationToken,
    mut on_progress: impl FnMut(BatchRenameProgress),
) -> Result<(BatchRenameReport, bool), AppError> {
    if items.is_empty() || items.len() > MAX_BATCH_RENAME_ITEMS {
        return Err(AppError::InvalidInput("batch rename items"));
    }

    struct ValidatedItem {
        old_path: RemotePath,
        new_path: RemotePath,
        old_name: String,
        new_name: String,
        expected_modified: Option<i64>,
    }

    let mut validated = Vec::with_capacity(items.len());
    let mut seen_old_lower = HashSet::with_capacity(items.len());
    for item in items {
        let old_path = RemotePath::parse(item.old_path)?;
        old_path.require_non_root()?;
        if old_path.parent()? != parent {
            return Err(AppError::InvalidInput("batch rename parent"));
        }
        let old_name = old_path.file_name()?.to_owned();
        let new_name_parsed = RemoteName::parse(item.new_name)?;
        let new_name = new_name_parsed.as_str().to_owned();
        let new_path = parent.join(&new_name_parsed)?;
        if !seen_old_lower.insert(old_name.to_ascii_lowercase()) {
            return Err(AppError::InvalidInput("duplicate rename source"));
        }
        validated.push(ValidatedItem {
            old_path,
            new_path,
            old_name,
            new_name,
            expected_modified: item.expected_modified,
        });
    }

    // Live preflight: verify mount, vaults, split package rules, live metadata, and collisions.
    let preflight = async {
        tokio::join!(
            available_mounts(api),
            api.list_vault_repos(),
            api.list_files(&mount_id, &parent)
        )
    };
    let (mounts_res, vaults_res, live_res) = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(AppError::Cancelled),
        result = preflight => result,
    };
    let mounts = mounts_res?.mounts;
    let mount = mounts
        .iter()
        .find(|item| item.id == mount_id.as_str())
        .ok_or(AppError::NotFound)?;
    if !mount.online {
        return Err(AppError::Forbidden);
    }

    let vaults = vaults_res.ok();
    if mount.primary && vaults.is_none() {
        return Err(AppError::Forbidden);
    }
    if let Some(repos) = vaults.as_deref()
        && is_vault_path(repos, &mount_id, &parent)
    {
        return Err(AppError::Forbidden);
    }

    let live_files = live_res?;
    let folder_is_split_pkg = live_files
        .iter()
        .any(|file| split_part(&file.name.to_ascii_lowercase()));

    let mut live_by_lower: HashMap<String, &FileInfo> = HashMap::with_capacity(live_files.len());
    let mut all_live_lower: HashSet<String> = HashSet::with_capacity(live_files.len());
    for file in &live_files {
        let lower = file.name.to_ascii_lowercase();
        live_by_lower.insert(lower.clone(), file);
        all_live_lower.insert(lower);
    }

    let mut outcomes: Vec<Option<BatchRenameOutcome>> = vec![None; validated.len()];
    let mut planned: Vec<PlannedRename> = Vec::new();
    let mut target_lowers: HashSet<String> = HashSet::new();
    let mut active_source_lowers: HashSet<String> = HashSet::new();

    for (idx, item) in validated.iter().enumerate() {
        if let Some(repos) = vaults.as_deref()
            && (is_vault_protected(repos, &mount_id, &item.old_path)
                || is_vault_protected(repos, &mount_id, &item.new_path))
        {
            return Err(AppError::Forbidden);
        }

        if item.old_name == item.new_name {
            outcomes[idx] = Some(outcome_ok(
                &item.old_path,
                &item.new_path,
                BatchRenameItemStatus::Skipped,
            ));
            continue;
        }

        let old_lower = item.old_name.to_ascii_lowercase();
        let Some(live) = live_by_lower.get(&old_lower) else {
            return Err(AppError::Conflict);
        };
        let is_dir = matches!(live.entry_type.as_str(), "dir" | "folder");
        if !is_dir
            && (split_part(&old_lower) || (folder_is_split_pkg && split_support_file(&old_lower)))
        {
            return Err(AppError::Forbidden);
        }
        if let Some(expected_mod) = item.expected_modified
            && super::insights::modified_millis(live.modified) != Some(expected_mod)
        {
            return Err(AppError::Conflict);
        }

        let new_lower = item.new_name.to_ascii_lowercase();
        if !target_lowers.insert(new_lower.clone()) {
            return Err(AppError::Conflict);
        }
        active_source_lowers.insert(old_lower.clone());
        planned.push(PlannedRename {
            outcome_index: idx,
            old_path: item.old_path.clone(),
            new_path: item.new_path.clone(),
            old_lower,
            new_lower,
        });
    }

    // Ensure no active rename targets an existing sibling that is NOT itself being renamed away.
    for op in &planned {
        if all_live_lower.contains(&op.new_lower) && !active_source_lowers.contains(&op.new_lower) {
            return Err(AppError::Conflict);
        }
    }

    let total = validated.len();
    let mut completed = outcomes.iter().filter(|item| item.is_some()).count();
    on_progress(BatchRenameProgress { completed, total });

    if !planned.is_empty() {
        let components = plan_rename_components(&planned);
        let used_lower = Mutex::new(all_live_lower);
        let mut last_emit = Instant::now();

        let mut executions = stream::iter(components)
            .map(|component| {
                let api_ref = api;
                let mount_ref = &mount_id;
                let parent_ref = &parent;
                let planned_ref = &planned;
                let used_ref = &used_lower;
                let cancel_ref = &cancel;
                async move {
                    execute_component(
                        api_ref,
                        mount_ref,
                        parent_ref,
                        planned_ref,
                        component,
                        used_ref,
                        cancel_ref,
                    )
                    .await
                }
            })
            .buffer_unordered(BATCH_RENAME_CONCURRENCY);

        while let Some(component_outcomes) = executions.next().await {
            for (idx, outcome) in component_outcomes {
                outcomes[idx] = Some(outcome);
                completed += 1;
            }
            if completed == total || last_emit.elapsed() >= Duration::from_millis(100) {
                on_progress(BatchRenameProgress { completed, total });
                last_emit = Instant::now();
            }
        }
    }

    let final_items: Vec<BatchRenameOutcome> = outcomes
        .into_iter()
        .enumerate()
        .map(|(idx, item)| {
            item.unwrap_or_else(|| {
                let fallback = &validated[idx];
                outcome_ok(
                    &fallback.old_path,
                    &fallback.new_path,
                    BatchRenameItemStatus::Cancelled,
                )
            })
        })
        .collect();

    let mut renamed = 0usize;
    let mut skipped = 0usize;
    let mut failed = 0usize;
    let mut cancelled = 0usize;
    for item in &final_items {
        match item.status {
            BatchRenameItemStatus::Renamed => renamed += 1,
            BatchRenameItemStatus::Skipped => skipped += 1,
            BatchRenameItemStatus::Failed => failed += 1,
            BatchRenameItemStatus::Cancelled => cancelled += 1,
        }
    }

    let cache_dirty = renamed > 0 || failed > 0;
    Ok((
        BatchRenameReport {
            total,
            renamed,
            skipped,
            failed,
            cancelled,
            items: final_items,
        },
        cache_dirty,
    ))
}

#[tauri::command]
pub async fn execute_file_tools_batch_rename(
    state: State<'_, AppState>,
    operation_id: Uuid,
    mount_id: String,
    parent_path: String,
    items: Vec<BatchRenameRequestItem>,
    channel: Channel<BatchRenameProgress>,
) -> CommandResult<BatchRenameReport> {
    let mount_id = MountId::parse(mount_id)?;
    let parent = RemotePath::parse(parent_path)?;
    let (_guard, cancel) = start_batch_rename(&state.file_tools, operation_id)?;
    if !state.api.session_info().await.authenticated {
        return Err(AppError::NotAuthenticated.into());
    }

    let (report, cache_dirty) =
        execute_batch_rename_inner(&state.api, mount_id, parent, items, cancel, |progress| {
            let _ = channel.send(progress);
        })
        .await?;

    if cache_dirty {
        let _ = state.cache.clear().await;
    }

    let mut fields = Map::new();
    fields.insert("total".to_owned(), Value::from(report.total));
    fields.insert("renamed".to_owned(), Value::from(report.renamed));
    fields.insert("skipped".to_owned(), Value::from(report.skipped));
    fields.insert("failed".to_owned(), Value::from(report.failed));
    fields.insert("cancelled".to_owned(), Value::from(report.cancelled));
    state
        .logger
        .info("file_tools", "batch_rename_completed", None, fields);

    Ok(report)
}

#[tauri::command]
pub fn cancel_file_tools_batch_rename(
    state: State<'_, AppState>,
    operation_id: Uuid,
) -> CommandResult<()> {
    let registry = lock(&state.file_tools.registry);
    if let Some((current, cancel)) = registry.batch_rename.as_ref()
        && *current == operation_id
    {
        cancel.cancel();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::{
        Method::{GET, PUT},
        MockServer,
    };
    use serde_json::json;

    fn op(idx: usize, old_name: &str, new_name: &str) -> PlannedRename {
        PlannedRename {
            outcome_index: idx,
            old_path: RemotePath::parse(format!("/{old_name}")).unwrap(),
            new_path: RemotePath::parse(format!("/{new_name}")).unwrap(),
            old_lower: old_name.to_ascii_lowercase(),
            new_lower: new_name.to_ascii_lowercase(),
        }
    }

    #[tokio::test]
    async fn account_change_cancels_rename_and_waits_for_the_session_guard() {
        let tools = FileTools::default();
        let (batch, cancel) = start_batch_rename(&tools, Uuid::new_v4()).unwrap();
        let mut change = std::pin::pin!(tools.account_change());
        assert!(futures_util::poll!(&mut change).is_pending());
        assert!(cancel.is_cancelled());
        assert!(matches!(
            start_batch_rename(&tools, Uuid::new_v4()),
            Err(AppError::Cancelled)
        ));

        drop(batch);
        let change = change.await;
        assert!(start_batch_rename(&tools, Uuid::new_v4()).is_err());
        drop(change);
        assert!(start_batch_rename(&tools, Uuid::new_v4()).is_ok());
    }

    #[tokio::test]
    async fn failed_cycle_rolls_back_or_reports_recovery_paths() {
        for (finish_status, rollback_status) in [(409, 200), (409, 409), (500, 409)] {
            let server = MockServer::start_async().await;
            let path = "/api/v2/mounts/main/files/move";
            let stage = server
                .mock_async(|when, then| {
                    when.method(PUT)
                        .path(path)
                        .query_param("path", "/A.txt")
                        .body_includes("/.suitcase-rename-");
                    then.status(200);
                })
                .await;
            let shift = server
                .mock_async(|when, then| {
                    when.method(PUT)
                        .path(path)
                        .query_param("path", "/B.txt")
                        .json_body(json!({"toMountId": "main", "toPath": "/A.txt"}));
                    then.status(200);
                })
                .await;
            let finish = server
                .mock_async(|when, then| {
                    when.method(PUT)
                        .path(path)
                        .query_param_matches("^path$", "^/\\.suitcase-rename-")
                        .json_body(json!({"toMountId": "main", "toPath": "/B.txt"}));
                    then.status(finish_status);
                })
                .await;
            let undo_shift = server
                .mock_async(|when, then| {
                    when.method(PUT)
                        .path(path)
                        .query_param("path", "/A.txt")
                        .json_body(json!({"toMountId": "main", "toPath": "/B.txt"}));
                    then.status(rollback_status);
                })
                .await;
            let undo_stage = server
                .mock_async(|when, then| {
                    when.method(PUT)
                        .path(path)
                        .query_param_matches("^path$", "^/\\.suitcase-rename-")
                        .json_body(json!({"toMountId": "main", "toPath": "/A.txt"}));
                    then.status(200);
                })
                .await;
            let live = server
                .mock_async(|when, then| {
                    when.method(GET)
                        .path("/api/v2/mounts/main/files/list")
                        .query_param("path", "/");
                    then.status(200).json_body(json!({"files": [
                        {"name": "A.txt", "type": "file", "modified": 1000, "size": 10}
                    ]}));
                })
                .await;

            let api = KoofrApi::new(&server.base_url()).unwrap();
            api.set_test_session("test-token").await;
            let mount = MountId::parse("main".into()).unwrap();
            let parent = RemotePath::parse("/".into()).unwrap();
            let ops = [op(0, "A.txt", "B.txt"), op(1, "B.txt", "A.txt")];
            let report = execute_component(
                &api,
                &mount,
                &parent,
                &ops,
                RenameComponent::Cycle(vec![0, 1]),
                &Mutex::new(HashSet::new()),
                &CancellationToken::new(),
            )
            .await;

            for mock in [stage, shift, finish] {
                mock.assert_calls_async(1).await;
            }
            undo_shift
                .assert_calls_async(usize::from(finish_status == 409))
                .await;
            assert!(
                report
                    .iter()
                    .all(|(_, item)| item.status == BatchRenameItemStatus::Failed)
            );
            if rollback_status == 200 {
                undo_stage.assert_calls_async(1).await;
                live.assert_calls_async(0).await;
                assert!(
                    report
                        .iter()
                        .all(|(_, item)| item.recovery_paths.is_empty())
                );
            } else {
                undo_stage.assert_calls_async(0).await;
                live.assert_calls_async(1).await;
                let head_paths = &report[0].1.recovery_paths;
                assert_eq!(head_paths.len(), if finish_status == 409 { 1 } else { 2 });
                assert!(head_paths[0].starts_with("/.suitcase-rename-"));
                if finish_status == 500 {
                    assert_eq!(head_paths[1], "/B.txt");
                }
                assert_eq!(report[1].1.recovery_paths, ["/A.txt"]);
            }
        }
    }

    #[tokio::test]
    async fn accepts_a_received_folder_discovered_only_in_shared_listing() {
        let server = MockServer::start_async().await;
        server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v2/mounts");
                then.status(200).json_body(json!({"mounts": []}));
            })
            .await;
        server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v2/shared");
                then.status(200).json_body(json!({"files": [{
                "name": "Shared", "type": "dir", "modified": 1000, "size": 0,
                "mount": {"id": "received", "name": "Shared", "type": "shared", "isShared": true}
            }]}));
            })
            .await;
        server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v2.1/vault/repos");
                then.status(200).json_body(json!({"repos": []}));
            })
            .await;
        server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/mounts/received/files/list")
                    .query_param("path", "/");
                then.status(200).json_body(json!({"files": [
                    {"name": "A.txt", "type": "file", "modified": 1000, "size": 10}
                ]}));
            })
            .await;
        let move_mock = server
            .mock_async(|when, then| {
                when.method(PUT)
                    .path("/api/v2/mounts/received/files/move")
                    .query_param("path", "/A.txt");
                then.status(200);
            })
            .await;

        let api = KoofrApi::new(&server.base_url()).unwrap();
        api.set_test_session("test-token").await;
        let (report, _) = execute_batch_rename_inner(
            &api,
            MountId::parse("received".into()).unwrap(),
            RemotePath::parse("/".into()).unwrap(),
            vec![BatchRenameRequestItem {
                old_path: "/A.txt".into(),
                new_name: "B.txt".into(),
                expected_modified: None,
            }],
            CancellationToken::new(),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(report.renamed, 1);
        move_mock.assert_calls_async(1).await;
    }

    #[test]
    fn planner_separates_singles_case_only_chains_and_cycles() {
        let ops = vec![
            op(0, "solo.txt", "renamed.txt"), // Single
            op(1, "IMG.JPG", "img.jpg"),      // CaseOnly
            op(2, "step1.txt", "step2.txt"),  // Chain 2 -> 3 -> 4
            op(3, "step2.txt", "step3.txt"),
            op(4, "step3.txt", "step4.txt"),
            op(5, "swapA.txt", "swapB.txt"), // Cycle 5 <-> 6
            op(6, "swapB.txt", "swapA.txt"),
        ];
        let components = plan_rename_components(&ops);
        assert!(components.contains(&RenameComponent::Single(0)));
        assert!(components.contains(&RenameComponent::CaseOnly(1)));
        assert!(components.contains(&RenameComponent::Chain(vec![2, 3, 4])));
        assert!(components.contains(&RenameComponent::Cycle(vec![5, 6])));
        assert_eq!(components.len(), 4);
    }

    #[tokio::test]
    async fn executes_chain_and_cycle_and_rejects_sibling_collision_before_moving() {
        let server = MockServer::start_async().await;
        server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v2/mounts");
                then.status(200).json_body(json!({
                    "mounts": [{"id": "main", "name": "Koofr", "type": "device", "online": true, "isPrimary": true, "isShared": false}]
                }));
            })
            .await;
        server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v2.1/vault/repos");
                then.status(200).json_body(json!({"repos": []}));
            })
            .await;
        server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/mounts/main/files/list")
                    .query_param("path", "/Docs");
                then.status(200).json_body(json!({
                    "files": [
                        {"name": "1.txt", "type": "file", "modified": 1000, "size": 10},
                        {"name": "2.txt", "type": "file", "modified": 1000, "size": 10},
                        {"name": "existing.txt", "type": "file", "modified": 1000, "size": 10},
                        {"name": "A.txt", "type": "file", "modified": 1000, "size": 10},
                        {"name": "B.txt", "type": "file", "modified": 1000, "size": 10}
                    ]
                }));
            })
            .await;

        let move_mock = server
            .mock_async(|when, then| {
                when.method(PUT).path("/api/v2/mounts/main/files/move");
                then.status(200).json_body(json!({}));
            })
            .await;

        let api = KoofrApi::new(&server.base_url()).unwrap();
        api.set_test_session("test-token").await;
        let mount_id = MountId::parse("main".into()).unwrap();
        let parent = RemotePath::parse("/Docs".into()).unwrap();

        // 1. Collision with unselected sibling ("existing.txt") rejects before any move.
        let collision = execute_batch_rename_inner(
            &api,
            mount_id.clone(),
            parent.clone(),
            vec![BatchRenameRequestItem {
                old_path: "/Docs/1.txt".into(),
                new_name: "EXISTING.TXT".into(),
                expected_modified: Some(1_000_000),
            }],
            CancellationToken::new(),
            |_| {},
        )
        .await;
        assert!(matches!(collision, Err(AppError::Conflict)));
        move_mock.assert_calls_async(0).await;

        // 2. Modified timestamp mismatch rejects before any move.
        let stale = execute_batch_rename_inner(
            &api,
            mount_id.clone(),
            parent.clone(),
            vec![BatchRenameRequestItem {
                old_path: "/Docs/1.txt".into(),
                new_name: "1-new.txt".into(),
                expected_modified: Some(999_000),
            }],
            CancellationToken::new(),
            |_| {},
        )
        .await;
        assert!(matches!(stale, Err(AppError::Conflict)));
        move_mock.assert_calls_async(0).await;

        // 3. Valid chain (1->2, 2->3) + 2-cycle (A<->B) executes cleanly:
        //    chain needs 2 moves, cycle needs 3 moves (temp hop) = 5 PUT /files/move calls.
        let (report, dirty) = execute_batch_rename_inner(
            &api,
            mount_id,
            parent,
            vec![
                BatchRenameRequestItem {
                    old_path: "/Docs/1.txt".into(),
                    new_name: "2.txt".into(),
                    expected_modified: Some(1_000_000),
                },
                BatchRenameRequestItem {
                    old_path: "/Docs/2.txt".into(),
                    new_name: "3.txt".into(),
                    expected_modified: Some(1_000_000),
                },
                BatchRenameRequestItem {
                    old_path: "/Docs/A.txt".into(),
                    new_name: "B.txt".into(),
                    expected_modified: Some(1_000_000),
                },
                BatchRenameRequestItem {
                    old_path: "/Docs/B.txt".into(),
                    new_name: "A.txt".into(),
                    expected_modified: Some(1_000_000),
                },
            ],
            CancellationToken::new(),
            |_| {},
        )
        .await
        .unwrap();

        assert!(dirty);
        assert_eq!(report.total, 4);
        assert_eq!(report.renamed, 4);
        assert_eq!(report.failed, 0);
        move_mock.assert_calls_async(5).await;
    }

    #[tokio::test]
    async fn rejects_vault_ancestor_and_split_package_files() {
        let server = MockServer::start_async().await;
        server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v2/mounts");
                then.status(200).json_body(json!({
                    "mounts": [{"id": "main", "name": "Koofr", "type": "device", "online": true, "isPrimary": true, "isShared": false}]
                }));
            })
            .await;
        server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v2.1/vault/repos");
                then.status(200).json_body(json!({
                    "repos": [{
                        "id": "v1",
                        "name": "Vault",
                        "mountId": "main",
                        "path": "/Safe/MyVault",
                        "salt": null,
                        "passwordValidator": "",
                        "passwordValidatorEncrypted": "",
                        "added": 0
                    }]
                }));
            })
            .await;
        server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/mounts/main/files/list")
                    .query_param("path", "/");
                then.status(200).json_body(json!({
                    "files": [
                        {"name": "Safe", "type": "dir", "modified": 1000, "size": 0},
                        {"name": "photo.jpg", "type": "file", "modified": 1000, "size": 10}
                    ]
                }));
            })
            .await;
        server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/mounts/main/files/list")
                    .query_param("path", "/SplitPkg");
                then.status(200).json_body(json!({
                    "files": [
                        {"name": "part-0000000001.bin", "type": "file", "modified": 1000, "size": 100},
                        {"name": "manifest.json", "type": "file", "modified": 1000, "size": 50}
                    ]
                }));
            })
            .await;

        let api = KoofrApi::new(&server.base_url()).unwrap();
        api.set_test_session("test-token").await;
        let mount_id = MountId::parse("main".into()).unwrap();

        let vault_ancestor = execute_batch_rename_inner(
            &api,
            mount_id.clone(),
            RemotePath::parse("/".into()).unwrap(),
            vec![BatchRenameRequestItem {
                old_path: "/Safe".into(),
                new_name: "RenamedSafe".into(),
                expected_modified: None,
            }],
            CancellationToken::new(),
            |_| {},
        )
        .await;
        assert!(matches!(vault_ancestor, Err(AppError::Forbidden)));

        let move_sibling = server
            .mock_async(|when, then| {
                when.method(PUT)
                    .path("/api/v2/mounts/main/files/move")
                    .query_param("path", "/photo.jpg");
                then.status(200);
            })
            .await;
        let (sibling, _) = execute_batch_rename_inner(
            &api,
            mount_id.clone(),
            RemotePath::parse("/".into()).unwrap(),
            vec![BatchRenameRequestItem {
                old_path: "/photo.jpg".into(),
                new_name: "trip.jpg".into(),
                expected_modified: None,
            }],
            CancellationToken::new(),
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(sibling.renamed, 1);
        move_sibling.assert_calls_async(1).await;

        let split_err = execute_batch_rename_inner(
            &api,
            mount_id,
            RemotePath::parse("/SplitPkg".into()).unwrap(),
            vec![BatchRenameRequestItem {
                old_path: "/SplitPkg/manifest.json".into(),
                new_name: "manifest-2.json".into(),
                expected_modified: None,
            }],
            CancellationToken::new(),
            |_| {},
        )
        .await;
        assert!(matches!(split_err, Err(AppError::Forbidden)));
    }
}
