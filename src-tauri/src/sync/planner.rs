use std::collections::{BTreeMap, BTreeSet};

use super::{Action, LocalEntry, RemoteEntry, ScanResult, SnapshotEntry, same_content};

pub(super) fn plan_actions(
    baseline: &BTreeMap<String, SnapshotEntry>,
    scan: &ScanResult,
) -> Vec<Action> {
    let mut paths = BTreeSet::new();
    paths.extend(baseline.keys().cloned());
    paths.extend(scan.local.keys().cloned());
    paths.extend(scan.remote.keys().cloned());
    let mut folded_paths = BTreeMap::new();
    let mut ambiguous_paths = BTreeSet::new();
    for relative in &paths {
        let folded = relative.to_lowercase();
        if let Some(existing) = folded_paths.insert(folded, relative.clone())
            && existing != *relative
        {
            ambiguous_paths.insert(existing);
            ambiguous_paths.insert(relative.clone());
        }
    }
    let initial = baseline.is_empty();
    let mut actions = Vec::new();
    for relative in paths {
        if ambiguous_paths.contains(&relative) {
            actions.push(Action::TypeConflict { relative });
            continue;
        }
        let local = scan.local.get(&relative);
        let remote = scan.remote.get(&relative);
        let previous = baseline.get(&relative);
        if let (Some(local), Some(remote)) = (local, remote)
            && local.kind != remote.kind
        {
            actions.push(Action::TypeConflict { relative });
            continue;
        }
        if local.is_some_and(|entry| entry.kind == "dir")
            || remote.is_some_and(|entry| entry.kind == "dir")
        {
            plan_directory_action(&mut actions, &relative, local, remote, previous, initial);
            continue;
        }
        let local_identity = local.map(|entry| entry.identity.clone());
        let remote_identity = remote.map(|entry| entry.identity.clone());
        match previous {
            None => match (local, remote) {
                (Some(local), None) => actions.push(Action::Upload {
                    relative,
                    local: local.clone(),
                    expected_remote: None,
                }),
                (None, Some(remote)) => actions.push(Action::Download {
                    relative,
                    remote: remote.clone(),
                    expected_local: None,
                }),
                (Some(local), Some(remote)) if !same_content(&local.identity, &remote.identity) => {
                    actions.push(Action::Conflict {
                        relative,
                        local: local.clone(),
                        remote: remote.clone(),
                    })
                }
                _ => {}
            },
            Some(previous) => {
                let local_changed = local_identity != previous.local;
                let remote_changed = remote_identity != previous.remote;
                match (local, remote) {
                    (Some(local), Some(remote))
                        if same_content(&local.identity, &remote.identity) => {}
                    (Some(local), Some(remote)) if local_changed && remote_changed => {
                        actions.push(Action::Conflict {
                            relative,
                            local: local.clone(),
                            remote: remote.clone(),
                        })
                    }
                    (Some(local), Some(_)) if local_changed => actions.push(Action::Upload {
                        relative,
                        local: local.clone(),
                        expected_remote: previous.remote.clone(),
                    }),
                    (Some(_), Some(remote)) if remote_changed => actions.push(Action::Download {
                        relative,
                        remote: remote.clone(),
                        expected_local: previous.local.clone(),
                    }),
                    (Some(local), None) if local_changed || previous.remote.is_none() => actions
                        .push(Action::Upload {
                            relative,
                            local: local.clone(),
                            expected_remote: None,
                        }),
                    (Some(local), None) => actions.push(Action::DeleteLocal {
                        relative,
                        expected: local.identity.clone(),
                    }),
                    (None, Some(remote)) if remote_changed || previous.local.is_none() => actions
                        .push(Action::Download {
                            relative,
                            remote: remote.clone(),
                            expected_local: None,
                        }),
                    (None, Some(remote)) => actions.push(Action::DeleteRemote {
                        relative,
                        remote: remote.clone(),
                    }),
                    (None, None) => {}
                    _ => {}
                }
            }
        }
    }
    actions.sort_by_key(|action| match action {
        Action::EnsureLocalDir { relative } | Action::EnsureRemoteDir { relative } => {
            (0_u8, relative.matches('/').count(), relative.clone())
        }
        Action::Upload { relative, .. }
        | Action::Download { relative, .. }
        | Action::Conflict { relative, .. }
        | Action::TypeConflict { relative } => (1, relative.matches('/').count(), relative.clone()),
        Action::MoveRemote { to_relative, .. } => {
            (1, to_relative.matches('/').count(), to_relative.clone())
        }
        Action::DeleteLocal { relative, .. } | Action::DeleteRemote { relative, .. } => (
            2,
            usize::MAX - relative.matches('/').count(),
            relative.clone(),
        ),
    });
    actions
}

/// Builds the next three-way baseline from the post-sync scans.
///
/// A path is recorded only when both sides agree (same kind and, for files, same
/// content). Anything that diverges — usually because it changed while the run was
/// in progress — keeps its previous baseline entry (or stays absent), so the next
/// scan still sees the change instead of silently accepting the divergence.
pub(super) fn merge_baseline(
    previous: &BTreeMap<String, SnapshotEntry>,
    local: &BTreeMap<String, LocalEntry>,
    remote: &BTreeMap<String, RemoteEntry>,
) -> BTreeMap<String, SnapshotEntry> {
    let mut baseline = BTreeMap::new();
    for relative in local.keys().chain(remote.keys()) {
        if baseline.contains_key(relative) {
            continue;
        }
        let agreed = match (local.get(relative), remote.get(relative)) {
            (Some(local), Some(remote))
                if local.kind == remote.kind
                    && (local.kind == "dir" || same_content(&local.identity, &remote.identity)) =>
            {
                Some(SnapshotEntry {
                    kind: local.kind.clone(),
                    local: Some(local.identity.clone()),
                    remote: Some(remote.identity.clone()),
                })
            }
            _ => None,
        };
        if let Some(entry) = agreed.or_else(|| previous.get(relative).cloned()) {
            baseline.insert(relative.clone(), entry);
        }
    }
    baseline
}

pub(super) fn coalesce_native_renames(actions: Vec<Action>) -> Vec<Action> {
    let mut used = vec![false; actions.len()];
    let mut moves = Vec::new();
    for (upload_index, upload) in actions.iter().enumerate() {
        let Action::Upload {
            relative: to_relative,
            local,
            expected_remote: None,
        } = upload
        else {
            continue;
        };
        if local.kind != "file" {
            continue;
        }
        let matching_deletes = actions
            .iter()
            .enumerate()
            .filter(|(_, action)| {
                matches!(action, Action::DeleteRemote { remote, .. }
                    if remote.kind == "file" && same_content(&local.identity, &remote.identity))
            })
            .map(|(index, _)| index)
            .collect::<Vec<_>>();
        if matching_deletes.len() != 1 {
            continue;
        }
        let delete_index = matching_deletes[0];
        let competing_uploads = actions
            .iter()
            .filter(|action| {
                matches!(action, Action::Upload { local, expected_remote: None, .. }
                    if local.kind == "file"
                        && matches!(&actions[delete_index], Action::DeleteRemote { remote, .. }
                            if same_content(&local.identity, &remote.identity)))
            })
            .count();
        if competing_uploads != 1 || used[delete_index] {
            continue;
        }
        let Action::DeleteRemote {
            relative: from_relative,
            remote,
        } = &actions[delete_index]
        else {
            continue;
        };
        used[upload_index] = true;
        used[delete_index] = true;
        moves.push(Action::MoveRemote {
            from_relative: from_relative.clone(),
            to_relative: to_relative.clone(),
            remote: remote.clone(),
        });
    }
    let mut result = actions
        .into_iter()
        .enumerate()
        .filter_map(|(index, action)| (!used[index]).then_some(action))
        .collect::<Vec<_>>();
    result.extend(moves);
    result.sort_by_key(|action| match action {
        Action::EnsureLocalDir { relative } | Action::EnsureRemoteDir { relative } => {
            (0_u8, relative.matches('/').count(), relative.clone())
        }
        Action::Upload { relative, .. }
        | Action::Download { relative, .. }
        | Action::Conflict { relative, .. }
        | Action::TypeConflict { relative } => (1, relative.matches('/').count(), relative.clone()),
        Action::MoveRemote { to_relative, .. } => {
            (1, to_relative.matches('/').count(), to_relative.clone())
        }
        Action::DeleteLocal { relative, .. } | Action::DeleteRemote { relative, .. } => (
            2,
            usize::MAX - relative.matches('/').count(),
            relative.clone(),
        ),
    });
    result
}

fn plan_directory_action(
    actions: &mut Vec<Action>,
    relative: &str,
    local: Option<&LocalEntry>,
    remote: Option<&RemoteEntry>,
    previous: Option<&SnapshotEntry>,
    initial: bool,
) {
    let local_dir = local.is_some_and(|entry| entry.kind == "dir");
    let remote_dir = remote.is_some_and(|entry| entry.kind == "dir");
    if local_dir && remote_dir {
        return;
    }
    // A directory without a usable two-sided baseline is new on the side where it
    // exists. Only a directory that both sides previously agreed on can propagate a
    // deletion; otherwise a freshly created folder would be planned as a delete.
    let new_on_one_side =
        initial || previous.is_none_or(|entry| entry.local.is_none() || entry.remote.is_none());
    if local_dir && !remote_dir {
        if new_on_one_side {
            actions.push(Action::EnsureRemoteDir {
                relative: relative.to_owned(),
            });
        } else {
            actions.push(Action::DeleteLocal {
                relative: relative.to_owned(),
                expected: local.unwrap().identity.clone(),
            });
        }
    } else if remote_dir && !local_dir {
        if new_on_one_side {
            actions.push(Action::EnsureLocalDir {
                relative: relative.to_owned(),
            });
        } else {
            actions.push(Action::DeleteRemote {
                relative: relative.to_owned(),
                remote: remote.unwrap().clone(),
            });
        }
    }
}
