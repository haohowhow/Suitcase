use std::{path::PathBuf, sync::Mutex};

use rusqlite::{Connection, OptionalExtension, params};

use super::{Identity, NativeSyncEntry, SyncIssue, SyncPairRecord, file_status, now_millis};
use crate::{
    error::AppError,
    file_ops::{MountId, RemotePath},
};

pub(super) struct SyncStore {
    pub(super) connection: Mutex<Connection>,
    device_id: String,
}

fn ensure_sync_pair_column(
    connection: &Connection,
    name: &str,
    definition: &str,
) -> Result<(), AppError> {
    let mut statement = connection
        .prepare("PRAGMA table_info(sync_pairs)")
        .map_err(|_| AppError::LocalData)?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|_| AppError::LocalData)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| AppError::LocalData)?;
    if columns.iter().any(|column| column == name) {
        return Ok(());
    }
    connection
        .execute(
            &format!("ALTER TABLE sync_pairs ADD COLUMN {name} {definition}"),
            [],
        )
        .map_err(|_| AppError::LocalData)?;
    Ok(())
}

impl SyncStore {
    pub(super) fn open(path: PathBuf) -> Result<Self, AppError> {
        let connection = Connection::open(path).map_err(|_| AppError::LocalData)?;
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE IF NOT EXISTS sync_pairs (
                   id TEXT PRIMARY KEY,
                   owner_id TEXT NOT NULL,
                   local_root TEXT NOT NULL,
                   mount_id TEXT NOT NULL,
                   remote_path TEXT NOT NULL,
                   paused INTEGER NOT NULL DEFAULT 0,
                   status TEXT NOT NULL DEFAULT 'initializing',
                   pending_items INTEGER NOT NULL DEFAULT 0,
                   pending_bytes INTEGER NOT NULL DEFAULT 0,
                   completed_items INTEGER NOT NULL DEFAULT 0,
                   total_items INTEGER NOT NULL DEFAULT 0,
                   completed_bytes INTEGER NOT NULL DEFAULT 0,
                   total_bytes INTEGER NOT NULL DEFAULT 0,
                   last_synced_at INTEGER,
                   issue_count INTEGER NOT NULL DEFAULT 0,
                   last_error_code TEXT,
                   baseline_json TEXT NOT NULL DEFAULT '{}'
                 );
                 CREATE INDEX IF NOT EXISTS sync_pairs_owner_idx ON sync_pairs(owner_id);
                 CREATE TABLE IF NOT EXISTS sync_issues (
                   id INTEGER PRIMARY KEY AUTOINCREMENT,
                   pair_id TEXT NOT NULL,
                   relative_path TEXT NOT NULL,
                   code TEXT NOT NULL,
                   message TEXT NOT NULL,
                   created_at INTEGER NOT NULL,
                   resolved INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX IF NOT EXISTS sync_issues_pair_idx ON sync_issues(pair_id, resolved);
                 CREATE TABLE IF NOT EXISTS sync_operations (
                   id TEXT PRIMARY KEY,
                   pair_id TEXT NOT NULL,
                   operation TEXT NOT NULL,
                   relative_path TEXT NOT NULL,
                   state TEXT NOT NULL,
                   updated_at INTEGER NOT NULL
                 );
                 CREATE TABLE IF NOT EXISTS sync_metadata (
                   key TEXT PRIMARY KEY,
                   value TEXT NOT NULL
                 );
                 CREATE TABLE IF NOT EXISTS sync_entries (
                   entry_key TEXT PRIMARY KEY,
                   pair_id TEXT NOT NULL,
                   local_relative TEXT NOT NULL,
                   remote_path TEXT NOT NULL,
                   kind TEXT NOT NULL,
                   size INTEGER NOT NULL,
                   modified INTEGER NOT NULL,
                   hash TEXT NOT NULL,
                   populated INTEGER NOT NULL DEFAULT 0,
                   UNIQUE(pair_id, local_relative)
                 );",
            )
            .map_err(|_| AppError::LocalData)?;
        ensure_sync_pair_column(&connection, "sync_mode", "TEXT NOT NULL DEFAULT 'classic'")?;
        ensure_sync_pair_column(&connection, "root_kind", "TEXT NOT NULL DEFAULT 'custom'")?;
        ensure_sync_pair_column(
            &connection,
            "migration_state",
            "TEXT NOT NULL DEFAULT 'none'",
        )?;
        ensure_sync_pair_column(
            &connection,
            "online_only_files",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        ensure_sync_pair_column(
            &connection,
            "locally_available_files",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        ensure_sync_pair_column(&connection, "pinned_files", "INTEGER NOT NULL DEFAULT 0")?;
        file_status::migrate(&connection)?;
        let device_id = connection
            .query_row(
                "SELECT value FROM sync_metadata WHERE key = 'device_id'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|_| AppError::LocalData)?;
        let device_id = if let Some(device_id) = device_id {
            device_id
        } else {
            let device_id = uuid::Uuid::new_v4().to_string();
            connection
                .execute(
                    "INSERT INTO sync_metadata (key, value) VALUES ('device_id', ?1)",
                    [&device_id],
                )
                .map_err(|_| AppError::LocalData)?;
            device_id
        };
        connection
            .execute(
                "UPDATE sync_operations SET state = 'retry', updated_at = ?1 WHERE state = 'running'",
                [now_millis()],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(Self {
            connection: Mutex::new(connection),
            device_id,
        })
    }

    pub(super) fn device_id(&self) -> &str {
        &self.device_id
    }

    pub(super) fn pairs_for_owner(&self, owner_id: &str) -> Result<Vec<SyncPairRecord>, AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        let mut statement = connection
            .prepare(
                "SELECT id, owner_id, local_root, mount_id, remote_path, paused, status,
                        pending_items, pending_bytes, completed_items, total_items,
                        completed_bytes, total_bytes, last_synced_at, issue_count,
                        last_error_code, baseline_json, sync_mode, root_kind, migration_state,
                        online_only_files, locally_available_files, pinned_files
                 FROM sync_pairs WHERE owner_id = ?1 ORDER BY id",
            )
            .map_err(|_| AppError::LocalData)?;
        let rows = statement
            .query_map([owner_id], decode_pair)
            .map_err(|_| AppError::LocalData)?;
        rows.map(|row| row.map_err(|_| AppError::LocalData))
            .collect()
    }

    pub(super) fn has_on_demand_pairs(&self) -> Result<bool, AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sync_pairs WHERE sync_mode = 'onDemand'",
                [],
                |row| row.get(0),
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(count > 0)
    }

    pub(super) fn pair(&self, pair_id: &str) -> Result<Option<SyncPairRecord>, AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .query_row(
                "SELECT id, owner_id, local_root, mount_id, remote_path, paused, status,
                        pending_items, pending_bytes, completed_items, total_items,
                        completed_bytes, total_bytes, last_synced_at, issue_count,
                        last_error_code, baseline_json, sync_mode, root_kind, migration_state,
                        online_only_files, locally_available_files, pinned_files
                 FROM sync_pairs WHERE id = ?1",
                [pair_id],
                decode_pair,
            )
            .optional()
            .map_err(|_| AppError::LocalData)
    }

    pub(super) fn insert_pair(&self, pair: &SyncPairRecord) -> Result<(), AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "INSERT INTO sync_pairs
                 (id, owner_id, local_root, mount_id, remote_path, paused, status, baseline_json,
                  sync_mode, root_kind, migration_state)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, 'initializing', '{}', ?6, ?7, ?8)",
                params![
                    pair.id,
                    pair.owner_id,
                    pair.local_root.to_string_lossy().to_string(),
                    pair.mount_id.as_str(),
                    pair.remote_path.as_str(),
                    pair.sync_mode,
                    pair.root_kind,
                    pair.migration_state,
                ],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(())
    }

    pub(super) fn delete_pair(&self, pair_id: &str) -> Result<(), AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        let transaction = connection
            .unchecked_transaction()
            .map_err(|_| AppError::LocalData)?;
        transaction
            .execute("DELETE FROM sync_issues WHERE pair_id = ?1", [pair_id])
            .map_err(|_| AppError::LocalData)?;
        transaction
            .execute("DELETE FROM sync_operations WHERE pair_id = ?1", [pair_id])
            .map_err(|_| AppError::LocalData)?;
        transaction
            .execute("DELETE FROM sync_entries WHERE pair_id = ?1", [pair_id])
            .map_err(|_| AppError::LocalData)?;
        transaction
            .execute("DELETE FROM sync_file_status WHERE pair_id = ?1", [pair_id])
            .map_err(|_| AppError::LocalData)?;
        transaction
            .execute(
                "DELETE FROM sync_native_reads WHERE pair_id = ?1",
                [pair_id],
            )
            .map_err(|_| AppError::LocalData)?;
        transaction
            .execute("DELETE FROM sync_pairs WHERE id = ?1", [pair_id])
            .map_err(|_| AppError::LocalData)?;
        transaction.commit().map_err(|_| AppError::LocalData)
    }

    pub(super) fn native_entry(
        &self,
        entry_key: &str,
    ) -> Result<Option<NativeSyncEntry>, AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .query_row(
                "SELECT entry_key, pair_id, local_relative, remote_path, kind, size, modified, hash, populated
                 FROM sync_entries WHERE entry_key = ?1",
                [entry_key],
                decode_native_entry,
            )
            .optional()
            .map_err(|_| AppError::LocalData)
    }

    pub(super) fn native_entry_for_local(
        &self,
        pair_id: &str,
        local_relative: &str,
    ) -> Result<Option<NativeSyncEntry>, AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .query_row(
                "SELECT entry_key, pair_id, local_relative, remote_path, kind, size, modified, hash, populated
                 FROM sync_entries WHERE pair_id = ?1 AND local_relative = ?2",
                params![pair_id, local_relative],
                decode_native_entry,
            )
            .optional()
            .map_err(|_| AppError::LocalData)
    }

    pub(super) fn native_entries_for_pair(
        &self,
        pair_id: &str,
    ) -> Result<Vec<NativeSyncEntry>, AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        let mut statement = connection
            .prepare(
                "SELECT entry_key, pair_id, local_relative, remote_path, kind, size, modified, hash, populated
                 FROM sync_entries WHERE pair_id = ?1 ORDER BY local_relative",
            )
            .map_err(|_| AppError::LocalData)?;
        let rows = statement
            .query_map([pair_id], decode_native_entry)
            .map_err(|_| AppError::LocalData)?;
        rows.map(|row| row.map_err(|_| AppError::LocalData))
            .collect()
    }

    pub(super) fn upsert_native_entry(
        &self,
        mut entry: NativeSyncEntry,
    ) -> Result<NativeSyncEntry, AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        let (entry_key, populated) = connection
            .query_row(
                "INSERT INTO sync_entries
                 (entry_key, pair_id, local_relative, remote_path, kind, size, modified, hash, populated)
                 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
                 WHERE EXISTS (SELECT 1 FROM sync_pairs WHERE id = ?2)
                 ON CONFLICT(pair_id, local_relative) DO UPDATE SET
                   remote_path = excluded.remote_path,
                   kind = excluded.kind,
                   size = excluded.size,
                   modified = excluded.modified,
                   hash = excluded.hash,
                   populated = MAX(sync_entries.populated, excluded.populated)
                 RETURNING entry_key, populated",
                params![
                    entry.entry_key,
                    entry.pair_id,
                    entry.local_relative,
                    entry.remote_path.as_str(),
                    entry.kind,
                    entry.identity.size,
                    entry.identity.modified,
                    entry.identity.hash,
                    i64::from(entry.populated),
                ],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|_| AppError::LocalData)?
            .ok_or(AppError::NotFound)?;
        entry.entry_key = entry_key;
        entry.populated = populated;
        Ok(entry)
    }

    pub(super) fn set_native_directory_populated(
        &self,
        pair_id: &str,
        local_relative: &str,
    ) -> Result<(), AppError> {
        if local_relative.is_empty() {
            return Ok(());
        }
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "UPDATE sync_entries SET populated = 1 WHERE pair_id = ?1 AND local_relative = ?2 AND kind = 'dir'",
                params![pair_id, local_relative],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(())
    }

    pub(super) fn rename_native_entry(
        &self,
        pair_id: &str,
        from_relative: &str,
        to_relative: &str,
        remote_path: &RemotePath,
    ) -> Result<(), AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "UPDATE sync_entries SET local_relative = ?3, remote_path = ?4
                 WHERE pair_id = ?1 AND local_relative = ?2",
                params![pair_id, from_relative, to_relative, remote_path.as_str()],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(())
    }

    pub(super) fn update_native_counts(
        &self,
        pair_id: &str,
        online_only: u64,
        available: u64,
        pinned: u64,
    ) -> Result<(), AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "UPDATE sync_pairs SET online_only_files = ?2, locally_available_files = ?3, pinned_files = ?4 WHERE id = ?1",
                params![pair_id, online_only as i64, available as i64, pinned as i64],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(())
    }

    pub(super) fn set_migration_state(&self, pair_id: &str, state: &str) -> Result<(), AppError> {
        if !matches!(state, "none" | "preflight" | "staging" | "ready" | "failed") {
            return Err(AppError::InvalidInput("sync migration state"));
        }
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "UPDATE sync_pairs SET migration_state = ?2 WHERE id = ?1",
                params![pair_id, state],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(())
    }

    pub(super) fn set_paused(&self, pair_id: &str, paused: bool) -> Result<(), AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "UPDATE sync_pairs SET paused = ?2, status = CASE WHEN ?2 = 1 THEN 'paused' ELSE 'initializing' END WHERE id = ?1",
                params![pair_id, i64::from(paused)],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn update_progress(
        &self,
        pair_id: &str,
        status: &str,
        pending_items: u64,
        pending_bytes: u64,
        completed_items: u64,
        total_items: u64,
        completed_bytes: u64,
        total_bytes: u64,
        last_synced_at: Option<i64>,
        error_code: Option<&str>,
    ) -> Result<(), AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "UPDATE sync_pairs SET status = ?2, pending_items = ?3, pending_bytes = ?4,
                 completed_items = ?5, total_items = ?6, completed_bytes = ?7, total_bytes = ?8,
                 last_synced_at = COALESCE(?9, last_synced_at), last_error_code = ?10 WHERE id = ?1",
                params![
                    pair_id,
                    status,
                    pending_items as i64,
                    pending_bytes as i64,
                    completed_items as i64,
                    total_items as i64,
                    completed_bytes as i64,
                    total_bytes as i64,
                    last_synced_at,
                    error_code,
                ],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(())
    }

    pub(super) fn add_issue(
        &self,
        pair_id: &str,
        relative_path: &str,
        code: &str,
        message: &str,
    ) -> Result<(), AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        let transaction = connection
            .unchecked_transaction()
            .map_err(|_| AppError::LocalData)?;
        let operation = if relative_path.is_empty() {
            "scan"
        } else {
            "sync"
        };
        file_status::record_issue(
            &transaction,
            pair_id,
            relative_path,
            operation,
            code,
            message,
        )?;
        transaction.commit().map_err(|_| AppError::LocalData)
    }

    pub(super) fn issues(&self, pair_id: &str) -> Result<Vec<SyncIssue>, AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        let mut statement = connection
            .prepare(
                "SELECT id, pair_id, relative_path, code, message, created_at, operation, COALESCE(updated_at, created_at)
                 FROM sync_issues WHERE pair_id = ?1 AND resolved = 0 ORDER BY COALESCE(updated_at, created_at) DESC, id DESC",
            )
            .map_err(|_| AppError::LocalData)?;
        let rows = statement
            .query_map([pair_id], |row| {
                Ok(SyncIssue {
                    id: row.get(0)?,
                    pair_id: row.get(1)?,
                    relative_path: row.get(2)?,
                    code: row.get(3)?,
                    message: row.get(4)?,
                    created_at: row.get(5)?,
                    operation: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|_| AppError::LocalData)?;
        rows.map(|row| row.map_err(|_| AppError::LocalData))
            .collect()
    }

    pub(super) fn operation(
        &self,
        pair_id: &str,
        operation: &str,
        relative: &str,
    ) -> Result<String, AppError> {
        let id = uuid::Uuid::new_v4().to_string();
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "INSERT INTO sync_operations (id, pair_id, operation, relative_path, state, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 'running', ?5)",
                params![id, pair_id, operation, relative, now_millis()],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(id)
    }

    pub(super) fn finish_operation(&self, operation_id: &str, state: &str) -> Result<(), AppError> {
        let connection = self.connection.lock().map_err(|_| AppError::LocalData)?;
        connection
            .execute(
                "UPDATE sync_operations SET state = ?2, updated_at = ?3 WHERE id = ?1",
                params![operation_id, state, now_millis()],
            )
            .map_err(|_| AppError::LocalData)?;
        Ok(())
    }
}

fn decode_pair(row: &rusqlite::Row<'_>) -> rusqlite::Result<SyncPairRecord> {
    let mount_id: String = row.get(3)?;
    let remote_path: String = row.get(4)?;
    let baseline_json: String = row.get(16)?;
    Ok(SyncPairRecord {
        id: row.get(0)?,
        owner_id: row.get(1)?,
        local_root: PathBuf::from(row.get::<_, String>(2)?),
        mount_id: MountId::parse(mount_id).map_err(|_| rusqlite::Error::InvalidQuery)?,
        remote_path: RemotePath::parse(remote_path).map_err(|_| rusqlite::Error::InvalidQuery)?,
        paused: row.get::<_, i64>(5)? != 0,
        status: row.get(6)?,
        pending_items: row.get::<_, i64>(7)?.max(0) as u64,
        pending_bytes: row.get::<_, i64>(8)?.max(0) as u64,
        completed_items: row.get::<_, i64>(9)?.max(0) as u64,
        total_items: row.get::<_, i64>(10)?.max(0) as u64,
        completed_bytes: row.get::<_, i64>(11)?.max(0) as u64,
        total_bytes: row.get::<_, i64>(12)?.max(0) as u64,
        last_synced_at: row.get(13)?,
        issue_count: row.get::<_, i64>(14)?.max(0) as u64,
        last_error_code: row.get(15)?,
        baseline: serde_json::from_str(&baseline_json).unwrap_or_default(),
        sync_mode: row.get(17)?,
        root_kind: row.get(18)?,
        migration_state: row.get(19)?,
        online_only_files: row.get::<_, i64>(20)?.max(0) as u64,
        locally_available_files: row.get::<_, i64>(21)?.max(0) as u64,
        pinned_files: row.get::<_, i64>(22)?.max(0) as u64,
    })
}

fn decode_native_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<NativeSyncEntry> {
    let remote_path =
        RemotePath::parse(row.get::<_, String>(3)?).map_err(|_| rusqlite::Error::InvalidQuery)?;
    Ok(NativeSyncEntry {
        entry_key: row.get(0)?,
        pair_id: row.get(1)?,
        local_relative: row.get(2)?,
        remote_path,
        kind: row.get(4)?,
        identity: Identity {
            size: row.get(5)?,
            modified: row.get(6)?,
            hash: row.get(7)?,
        },
        populated: row.get::<_, i64>(8)? != 0,
    })
}
