use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use super::{
    CommandResult, Entry, EntryId, Scan, Scope, ToolsResults, is_vault_path, koofr_hash,
    same_metadata, split_part, split_support_file,
};
use crate::{AppState, error::AppError, koofr_api::Mount};

pub(super) const LARGE_FILE_100M_BYTES: u64 = 100 * 1024 * 1024;
pub(super) const DAY_MILLIS: i64 = 86_400_000;
const COLD_180_DAYS: i64 = 180;
const COLD_365_DAYS: i64 = 365;
const DEFAULT_PAGE_LIMIT: usize = 50;
const MAX_PAGE_LIMIT: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileCategory {
    Video,
    Image,
    Audio,
    Document,
    Archive,
    Code,
    Disk,
    Executable,
    Database,
    Font,
    Other,
}

pub(super) fn classify_file(name: &str, content_type: &str) -> FileCategory {
    let ct = content_type.trim().to_ascii_lowercase();
    if ct.starts_with("image/") {
        return FileCategory::Image;
    }
    if ct.starts_with("video/") {
        return FileCategory::Video;
    }
    if ct.starts_with("audio/") {
        return FileCategory::Audio;
    }
    if ct == "application/pdf" {
        return FileCategory::Document;
    }

    let ext = file_extension(name);
    if is_image_ext(ext) {
        FileCategory::Image
    } else if is_video_ext(ext) {
        FileCategory::Video
    } else if is_audio_ext(ext) {
        FileCategory::Audio
    } else if is_document_ext(ext) {
        FileCategory::Document
    } else if is_archive_ext(ext) {
        FileCategory::Archive
    } else if is_code_ext(ext) {
        FileCategory::Code
    } else if is_disk_ext(ext) {
        FileCategory::Disk
    } else if is_executable_ext(ext) {
        FileCategory::Executable
    } else if is_database_ext(ext) {
        FileCategory::Database
    } else if is_font_ext(ext) {
        FileCategory::Font
    } else {
        FileCategory::Other
    }
}

fn file_extension(name: &str) -> &str {
    match name.rfind('.') {
        Some(dot) if dot > 0 && dot + 1 < name.len() => &name[dot + 1..],
        _ => "",
    }
}

fn normalized_extension(name: &str) -> String {
    file_extension(name).to_ascii_lowercase()
}

fn is_image_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "jfif"
            | "gif"
            | "webp"
            | "bmp"
            | "tif"
            | "tiff"
            | "ico"
            | "svg"
            | "heic"
            | "heif"
            | "avif"
            | "raw"
            | "cr2"
            | "cr3"
            | "nef"
            | "nrw"
            | "arw"
            | "srf"
            | "sr2"
            | "raf"
            | "orf"
            | "rw2"
            | "dng"
            | "pef"
            | "3fr"
            | "erf"
            | "mef"
            | "mos"
            | "mrw"
            | "x3f"
            | "psd"
            | "ai"
    )
}

fn is_video_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp4"
            | "m4v"
            | "mov"
            | "avi"
            | "wmv"
            | "flv"
            | "mkv"
            | "webm"
            | "mpeg"
            | "mpg"
            | "mpe"
            | "mts"
            | "m2ts"
            | "3gp"
            | "3g2"
            | "vob"
            | "ogv"
            | "rm"
            | "rmvb"
            | "asf"
            | "f4v"
    )
}

fn is_audio_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp3"
            | "wav"
            | "flac"
            | "aac"
            | "m4a"
            | "m4b"
            | "ogg"
            | "oga"
            | "opus"
            | "wma"
            | "aiff"
            | "aif"
            | "ape"
            | "alac"
            | "amr"
            | "mid"
            | "midi"
            | "dsd"
            | "dsf"
            | "dff"
    )
}

fn is_document_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "pdf"
            | "xlsx"
            | "xlsm"
            | "xlsb"
            | "xls"
            | "xltx"
            | "xltm"
            | "ods"
            | "numbers"
            | "docx"
            | "docm"
            | "doc"
            | "dotx"
            | "dotm"
            | "odt"
            | "pages"
            | "wps"
            | "pptx"
            | "pptm"
            | "ppt"
            | "potx"
            | "potm"
            | "ppsx"
            | "pps"
            | "odp"
            | "key"
            | "txt"
            | "md"
            | "markdown"
            | "rst"
            | "rtf"
            | "log"
            | "csv"
            | "tsv"
            | "tex"
            | "bib"
            | "org"
            | "adoc"
            | "asciidoc"
            | "epub"
            | "mobi"
            | "azw"
            | "azw3"
            | "kfx"
            | "fb2"
            | "lit"
            | "lrf"
            | "ibooks"
    )
}

fn is_archive_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "zip"
            | "rar"
            | "7z"
            | "tar"
            | "gz"
            | "bz2"
            | "xz"
            | "zst"
            | "zstd"
            | "lz"
            | "lzma"
            | "lz4"
            | "tgz"
            | "tbz"
            | "tbz2"
            | "txz"
            | "tzst"
            | "z"
            | "cab"
            | "arj"
            | "ace"
            | "sit"
            | "sitx"
    )
}

fn is_code_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "js" | "jsx"
            | "mjs"
            | "cjs"
            | "ts"
            | "tsx"
            | "json"
            | "jsonc"
            | "json5"
            | "html"
            | "htm"
            | "xhtml"
            | "xml"
            | "xsl"
            | "xslt"
            | "css"
            | "scss"
            | "sass"
            | "less"
            | "styl"
            | "py"
            | "pyw"
            | "ipynb"
            | "rb"
            | "php"
            | "go"
            | "rs"
            | "toml"
            | "java"
            | "kt"
            | "kts"
            | "scala"
            | "groovy"
            | "gradle"
            | "c"
            | "h"
            | "cc"
            | "cpp"
            | "cxx"
            | "hh"
            | "hpp"
            | "hxx"
            | "m"
            | "mm"
            | "cs"
            | "fs"
            | "fsx"
            | "vb"
            | "swift"
            | "dart"
            | "sh"
            | "bash"
            | "zsh"
            | "fish"
            | "sql"
            | "lua"
            | "pl"
            | "pm"
            | "r"
            | "jl"
            | "ex"
            | "exs"
            | "erl"
            | "elm"
            | "clj"
            | "cljs"
            | "hs"
            | "yaml"
            | "yml"
            | "ini"
            | "cfg"
            | "conf"
            | "env"
            | "properties"
            | "vue"
            | "svelte"
            | "astro"
    )
}

fn is_disk_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "iso" | "img" | "vhd" | "vhdx" | "vmdk" | "vdi" | "qcow2" | "cue" | "nrg" | "mds" | "mdf"
    )
}

fn is_executable_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "exe"
            | "msi"
            | "msix"
            | "appx"
            | "appxbundle"
            | "bat"
            | "cmd"
            | "com"
            | "ps1"
            | "apk"
            | "aab"
            | "ipa"
            | "app"
            | "deb"
            | "rpm"
            | "pkg"
            | "dmg"
            | "snap"
            | "flatpak"
            | "appimage"
    )
}

fn is_database_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "db" | "sqlite"
            | "sqlite3"
            | "mdb"
            | "accdb"
            | "dbf"
            | "parquet"
            | "orc"
            | "avro"
            | "arrow"
            | "feather"
    )
}

fn is_font_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "ttf" | "otf" | "woff" | "woff2" | "eot" | "ttc" | "pfa" | "pfb"
    )
}

pub(super) fn modified_millis(timestamp: i64) -> Option<i64> {
    if timestamp <= 0 {
        return None;
    }
    if timestamp < 1_000_000_000_000 {
        timestamp.checked_mul(1000)
    } else {
        Some(timestamp)
    }
}

pub(super) fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionBreakdown {
    pub extension: String,
    pub files: u64,
    pub bytes: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeBreakdownItem {
    pub category: FileCategory,
    pub files: u64,
    pub bytes: u64,
    pub top_extensions: Vec<ExtensionBreakdown>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsInsightsSummary {
    pub largest_file: Option<Entry>,
    pub large_files_100m_count: u64,
    pub large_files_100m_bytes: u64,
    pub cold_180d_count: u64,
    pub cold_180d_bytes: u64,
    pub cold_365d_count: u64,
    pub cold_365d_bytes: u64,
    pub unknown_modified_count: u64,
    pub type_breakdown: Vec<TypeBreakdownItem>,
    pub initial_largest: InsightsFilesPage,
    pub initial_cold: InsightsFilesPage,
}

#[derive(Default)]
struct CategoryAcc {
    files: u64,
    bytes: u64,
    extensions: HashMap<String, (u64, u64)>,
}

pub(super) fn build_insights_summary(scan: &Scan, now_ms: i64) -> ToolsInsightsSummary {
    let cutoff_180d = now_ms.saturating_sub(COLD_180_DAYS * DAY_MILLIS);
    let cutoff_365d = now_ms.saturating_sub(COLD_365_DAYS * DAY_MILLIS);

    let mut categories: HashMap<FileCategory, CategoryAcc> = HashMap::new();
    let mut largest_id: Option<(EntryId, u64)> = None;
    let mut large_files_100m_count = 0u64;
    let mut large_files_100m_bytes = 0u64;
    let mut cold_180d_count = 0u64;
    let mut cold_180d_bytes = 0u64;
    let mut cold_365d_count = 0u64;
    let mut cold_365d_bytes = 0u64;
    let mut unknown_modified_count = 0u64;

    for (scope_idx, scope) in scan.scopes.iter().enumerate() {
        for (entry_idx, node) in scope.nodes.iter().enumerate() {
            let Some(info) = node.info.as_ref() else {
                continue;
            };
            if node.removed {
                continue;
            }

            let category = classify_file(&info.name, &info.content_type);
            let ext = normalized_extension(&info.name);
            let cat = categories.entry(category).or_default();
            cat.files += 1;
            cat.bytes = cat.bytes.saturating_add(node.size);
            let ext_entry = cat.extensions.entry(ext).or_insert((0, 0));
            ext_entry.0 += 1;
            ext_entry.1 = ext_entry.1.saturating_add(node.size);

            if !node.complete {
                continue;
            }

            if node.size > 0 {
                let id = EntryId {
                    scope: scope_idx,
                    entry: entry_idx,
                };
                match largest_id {
                    None => largest_id = Some((id, node.size)),
                    Some((best_id, best_size)) => {
                        if node.size > best_size
                            || (node.size == best_size
                                && node.path.as_str()
                                    < scan.scopes[best_id.scope].nodes[best_id.entry]
                                        .path
                                        .as_str())
                        {
                            largest_id = Some((id, node.size));
                        }
                    }
                }
            }

            if node.size >= LARGE_FILE_100M_BYTES {
                large_files_100m_count += 1;
                large_files_100m_bytes = large_files_100m_bytes.saturating_add(node.size);
            }

            match modified_millis(info.modified) {
                None => {
                    unknown_modified_count += 1;
                }
                Some(ts) => {
                    if ts <= cutoff_180d {
                        cold_180d_count += 1;
                        cold_180d_bytes = cold_180d_bytes.saturating_add(node.size);
                    }
                    if ts <= cutoff_365d {
                        cold_365d_count += 1;
                        cold_365d_bytes = cold_365d_bytes.saturating_add(node.size);
                    }
                }
            }
        }
    }

    let mut type_breakdown: Vec<TypeBreakdownItem> = categories
        .into_iter()
        .filter(|(_, acc)| acc.files > 0)
        .map(|(category, acc)| {
            let mut exts: Vec<ExtensionBreakdown> = acc
                .extensions
                .into_iter()
                .map(|(extension, (files, bytes))| ExtensionBreakdown {
                    extension,
                    files,
                    bytes,
                })
                .collect();
            exts.sort_unstable_by(|a, b| {
                b.bytes
                    .cmp(&a.bytes)
                    .then_with(|| b.files.cmp(&a.files))
                    .then_with(|| a.extension.cmp(&b.extension))
            });
            exts.truncate(4);
            TypeBreakdownItem {
                category,
                files: acc.files,
                bytes: acc.bytes,
                top_extensions: exts,
            }
        })
        .collect();

    type_breakdown.sort_unstable_by(|a, b| {
        b.bytes
            .cmp(&a.bytes)
            .then_with(|| b.files.cmp(&a.files))
            .then_with(|| a.category.cmp(&b.category))
    });

    let largest_file = largest_id.map(|(id, _)| scan.scopes[id.scope].entry(id.scope, id.entry));
    let initial_largest = query_insights_files(
        scan,
        &InsightsFilesQuery {
            mode: InsightsQueryMode::Largest,
            min_size: None,
            older_than_days: None,
            category: None,
            mount_scope: None,
            search: None,
            sort: Some(InsightsSort::SizeDesc),
            offset: Some(0),
            limit: Some(DEFAULT_PAGE_LIMIT),
        },
        now_ms,
    );
    let initial_cold = query_insights_files(
        scan,
        &InsightsFilesQuery {
            mode: InsightsQueryMode::Cold,
            min_size: None,
            older_than_days: Some(180),
            category: None,
            mount_scope: None,
            search: None,
            sort: Some(InsightsSort::SizeDesc),
            offset: Some(0),
            limit: Some(DEFAULT_PAGE_LIMIT),
        },
        now_ms,
    );

    ToolsInsightsSummary {
        largest_file,
        large_files_100m_count,
        large_files_100m_bytes,
        cold_180d_count,
        cold_180d_bytes,
        cold_365d_count,
        cold_365d_bytes,
        unknown_modified_count,
        type_breakdown,
        initial_largest,
        initial_cold,
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InsightsQueryMode {
    Largest,
    Cold,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InsightsSort {
    SizeDesc,
    ModifiedAsc,
    ModifiedDesc,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsightsFilesQuery {
    pub mode: InsightsQueryMode,
    pub min_size: Option<u64>,
    pub older_than_days: Option<u32>,
    pub category: Option<FileCategory>,
    pub mount_scope: Option<usize>,
    pub search: Option<String>,
    pub sort: Option<InsightsSort>,
    pub offset: Option<usize>,
    pub limit: Option<usize>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InsightsFilesPage {
    pub total_count: usize,
    pub total_bytes: u64,
    pub items: Vec<Entry>,
    pub has_more: bool,
}

pub(super) fn query_insights_files(
    scan: &Scan,
    query: &InsightsFilesQuery,
    now_ms: i64,
) -> InsightsFilesPage {
    let limit = query
        .limit
        .unwrap_or(DEFAULT_PAGE_LIMIT)
        .clamp(1, MAX_PAGE_LIMIT);
    let offset = query.offset.unwrap_or(0);
    let older_than_days = i64::from(query.older_than_days.unwrap_or(180).clamp(1, 36_500));
    let cutoff_ms = now_ms.saturating_sub(older_than_days * DAY_MILLIS);
    let min_size = query.min_size.unwrap_or(0);
    let search = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_lowercase);

    let mut matched: Vec<(&Scope, usize, usize, u64, Option<i64>)> = Vec::new();
    let mut total_bytes = 0u64;

    for (scope_idx, scope) in scan.scopes.iter().enumerate() {
        if let Some(target_scope) = query.mount_scope
            && scope_idx != target_scope
        {
            continue;
        }
        let mount_lower = search.as_ref().map(|_| scope.mount.name.to_lowercase());
        for (entry_idx, node) in scope.nodes.iter().enumerate() {
            let Some(info) = node.info.as_ref() else {
                continue;
            };
            if node.removed || !node.complete || node.size < min_size {
                continue;
            }
            let modified_ms = modified_millis(info.modified);
            match query.mode {
                InsightsQueryMode::Largest => {
                    if node.size == 0 {
                        continue;
                    }
                }
                InsightsQueryMode::Cold => {
                    let Some(ts) = modified_ms else {
                        continue;
                    };
                    if ts > cutoff_ms {
                        continue;
                    }
                }
            }
            if let Some(target_category) = query.category
                && classify_file(&info.name, &info.content_type) != target_category
            {
                continue;
            }
            if let Some(needle) = search.as_deref() {
                let path_match = node.path.as_str().to_lowercase().contains(needle);
                let mount_match = mount_lower
                    .as_deref()
                    .is_some_and(|name| name.contains(needle));
                if !path_match && !mount_match {
                    continue;
                }
            }

            total_bytes = total_bytes.saturating_add(node.size);
            matched.push((scope, scope_idx, entry_idx, node.size, modified_ms));
        }
    }

    let sort = query.sort.unwrap_or(InsightsSort::SizeDesc);
    matched.sort_unstable_by(|a, b| {
        let primary = match sort {
            InsightsSort::SizeDesc => b.3.cmp(&a.3),
            InsightsSort::ModifiedAsc => match (a.4, b.4) {
                (Some(left), Some(right)) => left.cmp(&right),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            }
            .then_with(|| b.3.cmp(&a.3)),
            InsightsSort::ModifiedDesc => match (a.4, b.4) {
                (Some(left), Some(right)) => right.cmp(&left),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            }
            .then_with(|| b.3.cmp(&a.3)),
        };
        primary.then_with(|| {
            a.0.nodes[a.2]
                .path
                .as_str()
                .cmp(b.0.nodes[b.2].path.as_str())
        })
    });

    let total_count = matched.len();
    let end = offset.saturating_add(limit).min(total_count);
    let has_more = end < total_count;
    let items = if offset >= total_count {
        Vec::new()
    } else {
        matched[offset..end]
            .iter()
            .map(|(scope, scope_idx, entry_idx, _, _)| scope.entry(*scope_idx, *entry_idx))
            .collect()
    };

    InsightsFilesPage {
        total_count,
        total_bytes,
        items,
        has_more,
    }
}

#[tauri::command]
pub async fn file_tools_insights_files(
    state: State<'_, AppState>,
    id: Uuid,
    query: InsightsFilesQuery,
) -> CommandResult<InsightsFilesPage> {
    let run = state.file_tools.run(id)?;
    let data = tokio::select! {
        biased;
        _ = run.closed.cancelled() => return Err(AppError::Cancelled.into()),
        guard = run.data.read() => guard,
    };
    let scan = data.as_ref().ok_or(AppError::NotFound)?;
    Ok(query_insights_files(scan, &query, now_millis()))
}

#[tauri::command]
pub async fn remove_file_tools_file(
    state: State<'_, AppState>,
    id: Uuid,
    target: EntryId,
) -> CommandResult<ToolsResults> {
    let run = state.file_tools.run(id)?;
    let mut data = run.data.try_write().map_err(|_| AppError::Conflict)?;
    let scan = data.as_mut().ok_or(AppError::NotFound)?;

    let remove = async {
        let (scope, node) = scan.get(target)?;
        node.path.require_non_root()?;
        if target.entry == 0
            || node.protected
            || node.removed
            || !node.complete
            || !scope.mount.primary
        {
            return Err(AppError::Forbidden);
        }
        let expected = node.info.as_ref().ok_or(AppError::Forbidden)?;
        if koofr_hash(scope, node).is_none() {
            return Err(AppError::Forbidden);
        }

        let (mounts, vaults) =
            tokio::try_join!(state.api.list_mounts(), state.api.list_vault_repos())?;
        if !mounts.iter().any(|mount: &Mount| {
            mount.id == scope.id.as_str() && mount.online && mount.is_primary && !mount.is_shared
        }) || is_vault_path(&vaults, &scope.id, &node.path)
        {
            return Err(AppError::Forbidden);
        }

        let filename = node.path.file_name()?.to_ascii_lowercase();
        if split_support_file(&filename)
            && state
                .api
                .list_files(&scope.id, &node.path.parent()?)
                .await?
                .iter()
                .any(|item| split_part(&item.name.to_ascii_lowercase()))
        {
            return Err(AppError::Forbidden);
        }

        let info = state.api.file_info(&scope.id, &node.path).await?;
        if !same_metadata(expected, &info) {
            return Err(AppError::Conflict);
        }

        state
            .api
            .delete_conditional(
                &scope.id,
                &node.path,
                Some((&info.hash, info.size, info.modified)),
            )
            .await?;
        Ok(())
    };

    let result = tokio::select! {
        biased;
        _ = run.closed.cancelled() => Err(AppError::Cancelled),
        result = remove => result,
    };
    let _ = state.cache.clear().await;
    result?;
    scan.mark_removed(target);
    Ok(scan.results())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        file_ops::{MountId, RemotePath},
        file_tools::{Node, ToolsMount},
        koofr_api::FileInfo,
    };

    fn make_scope(id: &str, primary: bool) -> Scope {
        Scope {
            mount: ToolsMount {
                id: id.into(),
                name: id.into(),
                online: true,
                primary,
            },
            id: MountId::parse(id.into()).unwrap(),
            cached_folders: 0,
            nodes: vec![Node::directory(
                RemotePath::parse("/".into()).unwrap(),
                None,
            )],
        }
    }

    fn push_file(scope: &mut Scope, path: &str, size: u64, modified: i64, content_type: &str) {
        let name = path.rsplit('/').next().unwrap_or(path).to_owned();
        let mut node = Node::directory(RemotePath::parse(path.into()).unwrap(), Some(0));
        node.size = size;
        node.files = 1;
        node.modified = Some(modified);
        node.info = Some(FileInfo {
            name,
            entry_type: "file".into(),
            modified,
            size: i64::try_from(size).unwrap_or(0),
            content_type: content_type.into(),
            hash: "a".repeat(32),
            path: path.into(),
        });
        let idx = scope.nodes.len();
        scope.nodes[0].children.push(idx);
        scope.nodes[0].size += size;
        scope.nodes[0].files += 1;
        scope.nodes.push(node);
    }

    #[test]
    fn classifies_extensions_mime_types_and_dotfiles() {
        assert_eq!(classify_file("movie.mkv", ""), FileCategory::Video);
        assert_eq!(classify_file("clip", "video/mp4"), FileCategory::Video);
        assert_eq!(classify_file("photo.heic", ""), FileCategory::Image);
        assert_eq!(classify_file("track.flac", ""), FileCategory::Audio);
        assert_eq!(classify_file("report.pdf", ""), FileCategory::Document);
        assert_eq!(classify_file("notes.md", ""), FileCategory::Document);
        assert_eq!(classify_file("backup.tar.gz", ""), FileCategory::Archive);
        assert_eq!(classify_file("main.rs", ""), FileCategory::Code);
        assert_eq!(classify_file("ubuntu.iso", ""), FileCategory::Disk);
        assert_eq!(classify_file("setup.exe", ""), FileCategory::Executable);
        assert_eq!(classify_file("data.sqlite3", ""), FileCategory::Database);
        assert_eq!(classify_file("Inter.woff2", ""), FileCategory::Font);
        assert_eq!(classify_file(".gitignore", ""), FileCategory::Other);
        assert_eq!(classify_file("README", ""), FileCategory::Other);
    }

    #[test]
    fn builds_insights_summary_and_excludes_removed_files() {
        let now_ms = 2_000_000_000_000_i64;
        let days_ago = |days: i64| now_ms - days * DAY_MILLIS;

        let mut scope = make_scope("primary", true);
        push_file(
            &mut scope,
            "/video.mp4",
            250 * 1024 * 1024,
            days_ago(400),
            "video/mp4",
        );
        push_file(
            &mut scope,
            "/photo.jpg",
            12 * 1024 * 1024,
            days_ago(200),
            "",
        );
        push_file(&mut scope, "/recent.pdf", 5 * 1024 * 1024, days_ago(10), "");
        push_file(&mut scope, "/unknown.bin", 2048, 0, "");

        let mut scan = Scan {
            scopes: vec![scope],
        };
        let summary = build_insights_summary(&scan, now_ms);
        assert_eq!(
            summary.largest_file.as_ref().map(|e| e.path.as_str()),
            Some("/video.mp4")
        );
        assert_eq!(summary.large_files_100m_count, 1);
        assert_eq!(summary.large_files_100m_bytes, 250 * 1024 * 1024);
        assert_eq!(summary.cold_180d_count, 2);
        assert_eq!(
            summary.cold_180d_bytes,
            250 * 1024 * 1024 + 12 * 1024 * 1024
        );
        assert_eq!(summary.cold_365d_count, 1);
        assert_eq!(summary.unknown_modified_count, 1);
        assert_eq!(summary.type_breakdown[0].category, FileCategory::Video);
        assert_eq!(summary.type_breakdown[0].top_extensions[0].extension, "mp4");
        assert_eq!(summary.initial_largest.total_count, 4);
        assert_eq!(summary.initial_largest.items[0].path.as_str(), "/video.mp4");
        assert_eq!(summary.initial_cold.total_count, 2);
        assert_eq!(summary.initial_cold.items[0].path.as_str(), "/video.mp4");

        // Removing the largest file immediately excludes it from summary & queries.
        scan.mark_removed(EntryId { scope: 0, entry: 1 });
        let after = build_insights_summary(&scan, now_ms);
        assert_eq!(
            after.largest_file.as_ref().map(|e| e.path.as_str()),
            Some("/photo.jpg")
        );
        assert_eq!(after.large_files_100m_count, 0);
        assert_eq!(after.cold_365d_count, 0);
        assert_eq!(after.cold_180d_count, 1);
        assert_eq!(after.initial_largest.total_count, 3);
        assert_eq!(after.initial_cold.total_count, 1);
    }

    #[test]
    fn queries_largest_and_cold_files_with_filters_and_pagination() {
        let now_ms = 2_000_000_000_000_i64;
        let days_ago = |days: i64| now_ms - days * DAY_MILLIS;

        let mut scope0 = make_scope("primary", true);
        push_file(
            &mut scope0,
            "/Movies/film.mkv",
            500 * 1024 * 1024,
            days_ago(500),
            "",
        );
        push_file(
            &mut scope0,
            "/Docs/archive.zip",
            120 * 1024 * 1024,
            days_ago(200),
            "",
        );
        push_file(&mut scope0, "/Docs/notes.txt", 1024, days_ago(300), "");
        push_file(&mut scope0, "/Docs/zero.txt", 0, days_ago(300), "");

        let mut scope1 = make_scope("external", false);
        push_file(
            &mut scope1,
            "/Backup/iso.iso",
            800 * 1024 * 1024,
            days_ago(30),
            "",
        );

        let scan = Scan {
            scopes: vec![scope0, scope1],
        };

        // Largest across all mounts: excludes 0-byte files.
        let largest = query_insights_files(
            &scan,
            &InsightsFilesQuery {
                mode: InsightsQueryMode::Largest,
                min_size: Some(100 * 1024 * 1024),
                older_than_days: None,
                category: None,
                mount_scope: None,
                search: None,
                sort: Some(InsightsSort::SizeDesc),
                offset: Some(0),
                limit: Some(2),
            },
            now_ms,
        );
        assert_eq!(largest.total_count, 3);
        assert!(largest.has_more);
        assert_eq!(largest.items[0].path.as_str(), "/Backup/iso.iso");
        assert_eq!(largest.items[1].path.as_str(), "/Movies/film.mkv");

        // Cold >= 180 days, filtered to Document category.
        let cold_docs = query_insights_files(
            &scan,
            &InsightsFilesQuery {
                mode: InsightsQueryMode::Cold,
                min_size: None,
                older_than_days: Some(180),
                category: Some(FileCategory::Document),
                mount_scope: None,
                search: Some("notes".into()),
                sort: Some(InsightsSort::ModifiedAsc),
                offset: Some(0),
                limit: Some(50),
            },
            now_ms,
        );
        assert_eq!(cold_docs.total_count, 1);
        assert_eq!(cold_docs.items[0].path.as_str(), "/Docs/notes.txt");
        assert!(!cold_docs.has_more);
    }

    #[tokio::test]
    async fn concurrent_read_queries_on_run_data_do_not_conflict() {
        let now_ms = 2_000_000_000_000_i64;
        let mut scope = make_scope("primary", true);
        push_file(&mut scope, "/a.bin", 1024, now_ms - 200 * DAY_MILLIS, "");
        let run = crate::file_tools::Run::default();
        *run.data.write().await = Some(Scan {
            scopes: vec![scope],
        });

        let query_a = InsightsFilesQuery {
            mode: InsightsQueryMode::Largest,
            min_size: None,
            older_than_days: None,
            category: None,
            mount_scope: None,
            search: None,
            sort: None,
            offset: Some(0),
            limit: Some(50),
        };
        let query_b = InsightsFilesQuery {
            mode: InsightsQueryMode::Cold,
            min_size: None,
            older_than_days: Some(180),
            category: None,
            mount_scope: None,
            search: None,
            sort: None,
            offset: Some(0),
            limit: Some(50),
        };

        let (g1, g2) = tokio::join!(run.data.read(), run.data.read());
        let p1 = query_insights_files(g1.as_ref().unwrap(), &query_a, now_ms);
        let p2 = query_insights_files(g2.as_ref().unwrap(), &query_b, now_ms);
        assert_eq!(p1.total_count, 1);
        assert_eq!(p2.total_count, 1);
    }
}
