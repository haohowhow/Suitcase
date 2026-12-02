mod models;
mod public_links;
mod vault;

use std::{
    collections::{HashSet, hash_map::DefaultHasher},
    hash::{Hash, Hasher},
    time::Duration,
};

use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, Url, header};
use serde::Serialize;
use serde_json::Map;
use tokio::sync::RwLock;
use zeroize::Zeroize;

use crate::{
    error::AppError,
    file_ops::{MountId, RemoteName, RemotePath},
    logging::AppLogger,
};

pub use models::{FileInfo, LocatedFile, Mount, SearchPage, SessionInfo, TrashItem, TrashList};
use models::{
    FileListResponse, MountListResponse, SearchResponse, SharedListResponse, TokenResponse,
    TrashListResponse,
};
pub use public_links::{PublicLink, PublicLinkKind};
pub use vault::{VaultRepo, VaultRepoCreate};

const USER_AGENT: &str = concat!("Suitcase/", env!("CARGO_PKG_VERSION"));
/// Upper bound for a whole metadata request (listing, rename, delete, ...). Without
/// it a connection that stops answering would hang the caller forever.
const METADATA_TIMEOUT: Duration = Duration::from_secs(60);
/// How long a content request may wait for the response headers, and how long a
/// response body may go without delivering any bytes.
pub const BODY_STALL_TIMEOUT: Duration = Duration::from_secs(60);

/// Reads the next chunk of a response body, failing with
/// [`AppError::NetworkStalled`] when nothing arrives for [`BODY_STALL_TIMEOUT`].
pub async fn next_body_chunk<S, T>(stream: &mut S) -> Result<Option<T>, AppError>
where
    S: futures_util::Stream<Item = Result<T, reqwest::Error>> + Unpin,
{
    use futures_util::StreamExt;

    match tokio::time::timeout(BODY_STALL_TIMEOUT, stream.next()).await {
        Err(_) => Err(AppError::NetworkStalled),
        Ok(None) => Ok(None),
        Ok(Some(Ok(chunk))) => Ok(Some(chunk)),
        Ok(Some(Err(error))) => Err(AppError::Network(error)),
    }
}

#[derive(Debug)]
struct Session {
    token: String,
    user_id: Option<String>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.token.zeroize();
    }
}

pub struct KoofrApi {
    base_url: Url,
    client: Client,
    session: RwLock<Option<Session>>,
    account_scope: RwLock<Option<String>>,
    logger: Option<AppLogger>,
}

impl KoofrApi {
    pub fn production(logger: AppLogger) -> Result<Self, AppError> {
        Ok(Self::new("https://app.koofr.net")?.with_logger(logger))
    }

    fn with_logger(mut self, logger: AppLogger) -> Self {
        self.logger = Some(logger);
        self
    }

    pub(crate) fn new(base_url: &str) -> Result<Self, AppError> {
        let base_url = Url::parse(base_url).map_err(|_| AppError::Initialization)?;
        if base_url.scheme() != "https" && !cfg!(test) {
            return Err(AppError::Initialization);
        }
        let client = Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(15))
            .tcp_keepalive(Duration::from_secs(30))
            .build()
            .map_err(|_| AppError::Initialization)?;
        Ok(Self {
            base_url,
            client,
            session: RwLock::new(None),
            account_scope: RwLock::new(None),
            logger: None,
        })
    }

    pub async fn authenticate(&self, email: &str, password: &str) -> Result<SessionInfo, AppError> {
        let result = self.exchange_app_password(email, password).await;
        if let Err(error) = &result
            && let Some(logger) = &self.logger
        {
            logger.command_error("auth", "authenticate", None, error);
        }
        result
    }

    async fn exchange_app_password(
        &self,
        email: &str,
        password: &str,
    ) -> Result<SessionInfo, AppError> {
        if email.trim().is_empty() || password.is_empty() {
            return Err(AppError::InvalidInput("credentials"));
        }
        self.disconnect().await;
        #[derive(Serialize)]
        struct Credentials<'a> {
            email: &'a str,
            password: &'a str,
        }

        let url = self.endpoint(&["token"])?;
        let request = self
            .client
            .post(url)
            .timeout(METADATA_TIMEOUT)
            .json(&Credentials { email, password });
        let response = self.send("authenticate", request).await?;
        match response.status() {
            StatusCode::UNAUTHORIZED => return Err(AppError::AuthenticationFailed),
            StatusCode::TOO_MANY_REQUESTS => return Err(AppError::AuthenticationRateLimited),
            _ => {}
        }
        let response = Self::expect_status(response, &[StatusCode::OK])?;
        let user_id = response
            .headers()
            .get("x-user-id")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let token: TokenResponse = self.decode_json(response).await?;
        if token.token.is_empty() {
            return Err(AppError::AuthenticationFailed);
        }

        let info = SessionInfo {
            authenticated: true,
            user_id: user_id.clone(),
        };
        *self.session.write().await = Some(Session {
            token: token.token,
            user_id,
        });
        *self.account_scope.write().await = Some(account_scope(email, info.user_id.as_deref()));
        Ok(info)
    }

    /// Lets tests in other modules talk to a mock server as a signed-in client.
    #[cfg(test)]
    pub(crate) async fn set_test_session(&self, token: &str) {
        *self.session.write().await = Some(Session {
            token: token.to_owned(),
            user_id: None,
        });
    }

    pub async fn disconnect(&self) {
        *self.session.write().await = None;
        *self.account_scope.write().await = None;
    }

    pub async fn session_info(&self) -> SessionInfo {
        let session = self.session.read().await;
        SessionInfo {
            authenticated: session.is_some(),
            user_id: session.as_ref().and_then(|session| session.user_id.clone()),
        }
    }

    pub async fn recovery_scope(&self) -> Result<String, AppError> {
        self.account_scope
            .read()
            .await
            .clone()
            .ok_or(AppError::AccountIdentityUnavailable)
    }

    pub async fn list_mounts(&self) -> Result<Vec<Mount>, AppError> {
        let url = self.endpoint(&["api", "v2", "mounts"])?;
        let request = self.authenticated_request(Method::GET, url).await?;
        let response = self.send("list_mounts", request).await?;
        let response = Self::expect_status(response, &[StatusCode::OK])?;
        let payload: MountListResponse = self.decode_json(response).await?;
        Ok(payload.mounts)
    }

    pub async fn list_files(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
    ) -> Result<Vec<FileInfo>, AppError> {
        let mut url = self.mount_endpoint(mount_id, &["files", "list"])?;
        url.query_pairs_mut().append_pair("path", path.as_str());
        let request = self.authenticated_request(Method::GET, url).await?;
        let response = self.send("list_files", request).await?;
        let response = Self::expect_status(response, &[StatusCode::OK])?;
        let mut payload: FileListResponse = self.decode_json(response).await?;
        for file in &mut payload.files {
            file.path = path
                .join(&RemoteName::parse(file.name.clone())?)?
                .as_str()
                .to_owned();
        }
        Ok(payload.files)
    }

    pub async fn file_info(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
    ) -> Result<FileInfo, AppError> {
        let mut url = self.mount_endpoint(mount_id, &["files", "info"])?;
        url.query_pairs_mut().append_pair("path", path.as_str());
        let request = self.authenticated_request(Method::GET, url).await?;
        let response = self.send("file_info", request).await?;
        let response = Self::expect_status(response, &[StatusCode::OK])?;
        let mut file = self.decode_json::<FileInfo>(response).await?;
        file.path = path.as_str().to_owned();
        Ok(file)
    }

    pub async fn list_recent(&self) -> Result<Vec<LocatedFile>, AppError> {
        let mut url = self.endpoint(&["api", "v2", "search"])?;
        url.query_pairs_mut()
            .append_pair("limit", "1000")
            .append_pair("offset", "0")
            .append_pair("sortField", "mtime")
            .append_pair("sortDir", "desc")
            .append_pair("mountId", "")
            .append_pair("path", "");
        Ok(self
            .search_request(url, "list_recent", 0, 1000)
            .await?
            .files)
    }

    pub async fn search_files(
        &self,
        query: &str,
        mount: Option<&MountId>,
        folder: Option<&RemotePath>,
        offset: u32,
    ) -> Result<SearchPage, AppError> {
        const LIMIT: u32 = 100;
        let query = query.trim();
        if query.len() > 1024 || query.contains('\0') {
            return Err(AppError::InvalidInput("search query"));
        }
        let query = format!(
            "{query}{}",
            " ".repeat(3_usize.saturating_sub(query.chars().count()))
        );
        let mut url = self.endpoint(&["api", "v2", "search"])?;
        url.query_pairs_mut()
            .append_pair("query", &query)
            .append_pair("limit", &LIMIT.to_string())
            .append_pair("offset", &offset.to_string())
            .append_pair("mountId", mount.map_or("", MountId::as_str))
            .append_pair("path", folder.map_or("", RemotePath::as_str));
        self.search_request(url, "search_files", offset, LIMIT)
            .await
    }

    async fn search_request(
        &self,
        url: Url,
        operation: &'static str,
        offset: u32,
        limit: u32,
    ) -> Result<SearchPage, AppError> {
        let request = self.authenticated_request(Method::GET, url).await?;
        let response = self.send(operation, request).await?;
        let response = Self::expect_status(response, &[StatusCode::OK])?;
        let payload: SearchResponse = self.decode_json(response).await?;
        let next_offset = if payload.hits.len() >= limit as usize {
            offset.checked_add(limit)
        } else {
            None
        };

        let files = payload
            .hits
            .into_iter()
            .map(|hit| {
                let mount_name = hit
                    .mount
                    .as_ref()
                    .or_else(|| payload.mounts.get(&hit.mount_id))
                    .map(|mount| mount.name.clone())
                    .unwrap_or_default();
                LocatedFile {
                    mount_id: hit.mount_id,
                    mount_name,
                    name: hit.name,
                    entry_type: hit.entry_type,
                    modified: hit.modified.unwrap_or(0),
                    size: hit.size.unwrap_or(-1),
                    content_type: hit.content_type,
                    hash: hit.hash,
                    path: hit.path,
                    share_direction: None,
                }
            })
            .collect();
        Ok(SearchPage { files, next_offset })
    }

    pub async fn list_shared(&self) -> Result<Vec<LocatedFile>, AppError> {
        let url = self.endpoint(&["api", "v2", "shared"])?;
        let request = self.authenticated_request(Method::GET, url).await?;
        let response = self.send("list_shared", request).await?;
        let response = Self::expect_status(response, &[StatusCode::OK])?;
        let payload: SharedListResponse = self.decode_json(response).await?;

        Ok(payload
            .files
            .into_iter()
            .map(|file| {
                let share_direction = if file.mount.is_shared {
                    "received"
                } else {
                    "outgoing"
                };
                LocatedFile {
                    mount_id: file.mount.id,
                    mount_name: file.mount.name,
                    name: file.name,
                    entry_type: file.entry_type,
                    modified: file.modified,
                    size: file.size,
                    content_type: file.content_type,
                    hash: file.hash,
                    path: "/".to_owned(),
                    share_direction: Some(share_direction.to_owned()),
                }
            })
            .collect())
    }

    pub async fn list_trash(&self) -> Result<TrashList, AppError> {
        let mut cursor: Option<String> = None;
        let mut seen_cursors = HashSet::new();
        let mut items = Vec::new();
        let mut retention_days = 0;

        loop {
            let mut url = self.endpoint(&["api", "v2", "trash"])?;
            if let Some(current_cursor) = cursor.as_deref() {
                url.query_pairs_mut().append_pair("cursor", current_cursor);
            } else {
                url.query_pairs_mut()
                    .append_pair("pageSize", "1000")
                    .append_pair("sortField", "deleted")
                    .append_pair("sortDir", "desc");
            }
            let request = self.authenticated_request(Method::GET, url).await?;
            let response = self.send("list_trash", request).await?;
            let response = Self::expect_status(response, &[StatusCode::OK])?;
            let payload: TrashListResponse = self.decode_json(response).await?;
            if retention_days == 0 {
                retention_days = payload.retention_days;
            }
            items.extend(payload.files.into_iter().map(|file| {
                TrashItem {
                    mount_name: payload
                        .mounts
                        .get(&file.mount_id)
                        .map(|mount| mount.name.clone())
                        .unwrap_or_default(),
                    version_id: file.id,
                    mount_id: file.mount_id,
                    path: file.path,
                    name: file.name,
                    deleted: file.deleted,
                    size: file.size,
                    content_type: file.content_type,
                }
            }));

            let Some(next_cursor) = payload.page_info.cursor else {
                break;
            };
            if !seen_cursors.insert(next_cursor.clone()) {
                break;
            }
            cursor = Some(next_cursor);
        }

        Ok(TrashList {
            items,
            retention_days,
        })
    }

    pub async fn restore_trash(&self, files: &[(MountId, RemotePath)]) -> Result<(), AppError> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct TrashFile<'a> {
            mount_id: &'a str,
            path: &'a str,
        }
        #[derive(Serialize)]
        struct RestoreRequest<'a> {
            files: Vec<TrashFile<'a>>,
        }

        let request = RestoreRequest {
            files: files
                .iter()
                .map(|(mount_id, path)| TrashFile {
                    mount_id: mount_id.as_str(),
                    path: path.as_str(),
                })
                .collect(),
        };
        let url = self.endpoint(&["api", "v2", "trash", "undelete"])?;
        let request = self
            .authenticated_request(Method::POST, url)
            .await?
            .json(&request);
        let response = self.send("restore_trash", request).await?;
        Self::expect_status(
            response,
            &[
                StatusCode::OK,
                StatusCode::CREATED,
                StatusCode::ACCEPTED,
                StatusCode::NO_CONTENT,
            ],
        )?;
        Ok(())
    }

    pub async fn empty_trash(&self) -> Result<(), AppError> {
        let url = self.endpoint(&["api", "v2", "trash"])?;
        let request = self.authenticated_request(Method::DELETE, url).await?;
        let response = self.send("empty_trash", request).await?;
        Self::expect_status(
            response,
            &[StatusCode::OK, StatusCode::ACCEPTED, StatusCode::NO_CONTENT],
        )?;
        Ok(())
    }

    pub async fn create_folder(
        &self,
        mount_id: &MountId,
        parent: &RemotePath,
        name: &RemoteName,
    ) -> Result<(), AppError> {
        #[derive(Serialize)]
        struct Folder<'a> {
            name: &'a str,
        }
        let mut url = self.mount_endpoint(mount_id, &["files", "folder"])?;
        url.query_pairs_mut().append_pair("path", parent.as_str());
        let request = self
            .authenticated_request(Method::POST, url)
            .await?
            .json(&Folder {
                name: name.as_str(),
            });
        let response = self.send("create_folder", request).await?;
        Self::expect_status(response, &[StatusCode::OK, StatusCode::CREATED])?;
        Ok(())
    }

    pub async fn delete(&self, mount_id: &MountId, path: &RemotePath) -> Result<(), AppError> {
        self.delete_conditional(mount_id, path, None).await
    }

    pub async fn delete_conditional(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
        expected: Option<(&str, i64, i64)>,
    ) -> Result<(), AppError> {
        self.remove_with_conditions(mount_id, path, expected, None)
            .await
    }

    pub async fn delete_empty_folder(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
        modified: i64,
    ) -> Result<(), AppError> {
        self.remove_with_conditions(mount_id, path, None, Some(modified))
            .await
    }

    async fn remove_with_conditions(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
        expected: Option<(&str, i64, i64)>,
        empty_folder_modified: Option<i64>,
    ) -> Result<(), AppError> {
        path.require_non_root()?;
        let mut url = self.mount_endpoint(mount_id, &["files", "remove"])?;
        url.query_pairs_mut().append_pair("path", path.as_str());
        if let Some((hash, size, modified)) = expected {
            if !hash.is_empty() {
                url.query_pairs_mut().append_pair("removeIfHash", hash);
            }
            url.query_pairs_mut()
                .append_pair("removeIfSize", &size.to_string())
                .append_pair("removeIfModified", &modified.to_string());
        }
        if let Some(modified) = empty_folder_modified {
            url.query_pairs_mut()
                .append_pair("removeIfEmpty", "")
                .append_pair("removeIfModified", &modified.to_string());
        }
        let request = self.authenticated_request(Method::DELETE, url).await?;
        let response = self.send("delete", request).await?;
        Self::expect_status(response, &[StatusCode::OK])?;
        Ok(())
    }

    pub async fn move_to(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
        destination_mount_id: &MountId,
        destination_path: &RemotePath,
    ) -> Result<(), AppError> {
        self.relocate(
            "move",
            mount_id,
            path,
            destination_mount_id,
            destination_path,
        )
        .await
    }

    pub async fn copy_to(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
        destination_mount_id: &MountId,
        destination_path: &RemotePath,
    ) -> Result<(), AppError> {
        self.relocate(
            "copy",
            mount_id,
            path,
            destination_mount_id,
            destination_path,
        )
        .await
    }

    async fn relocate(
        &self,
        operation: &'static str,
        mount_id: &MountId,
        path: &RemotePath,
        destination_mount_id: &MountId,
        destination_path: &RemotePath,
    ) -> Result<(), AppError> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Destination<'a> {
            to_mount_id: &'a str,
            to_path: &'a str,
        }
        let mut url = self.mount_endpoint(mount_id, &["files", operation])?;
        url.query_pairs_mut().append_pair("path", path.as_str());
        let request = self
            .authenticated_request(Method::PUT, url)
            .await?
            .json(&Destination {
                to_mount_id: destination_mount_id.as_str(),
                to_path: destination_path.as_str(),
            });
        let response = self.send(operation, request).await?;
        Self::expect_status(response, &[StatusCode::OK])?;
        Ok(())
    }

    pub async fn upload(
        &self,
        mount_id: &MountId,
        directory: &RemotePath,
        file_name: &RemoteName,
        body: reqwest::Body,
        content_length: u64,
    ) -> Result<FileInfo, AppError> {
        self.upload_conditional(
            mount_id,
            directory,
            file_name,
            body,
            content_length,
            None,
            0,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn upload_conditional(
        &self,
        mount_id: &MountId,
        directory: &RemotePath,
        file_name: &RemoteName,
        body: reqwest::Body,
        content_length: u64,
        expected: Option<(&str, i64, i64)>,
        modified: i64,
    ) -> Result<FileInfo, AppError> {
        let mut url = self.content_mount_endpoint(mount_id, &["files", "put"])?;
        url.query_pairs_mut()
            .append_pair("path", directory.as_str())
            .append_pair("filename", file_name.as_str())
            .append_pair("info", "true")
            .append_pair("autorename", "false");
        if modified > 0 {
            url.query_pairs_mut()
                .append_pair("modified", &modified.to_string());
        }
        if let Some((hash, size, previous_modified)) = expected {
            url.query_pairs_mut()
                .append_pair("overwrite", "true")
                .append_pair("overwriteIfSize", &size.to_string())
                .append_pair("overwriteIfModified", &previous_modified.to_string());
            if !hash.is_empty() {
                url.query_pairs_mut().append_pair("overwriteIfHash", hash);
            }
        }
        let part = reqwest::multipart::Part::stream_with_length(body, content_length)
            .file_name(file_name.as_str().to_owned())
            .mime_str("application/octet-stream")?;
        let form = reqwest::multipart::Form::new().part("file", part);
        // No total timeout: a large upload legitimately takes hours. Callers watch
        // the upload's own progress instead.
        let request = self
            .content_request(Method::POST, url)
            .await?
            .multipart(form);
        let response = self.send("upload", request).await?;
        let response = Self::expect_status(response, &[StatusCode::OK])?;
        self.decode_json(response).await
    }

    pub async fn download_response(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
    ) -> Result<Response, AppError> {
        self.download_response_from(mount_id, path, 0).await
    }

    pub async fn download_response_from(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
        offset: u64,
    ) -> Result<Response, AppError> {
        self.request_download(mount_id, path, offset, true).await
    }

    pub(crate) async fn probe_download_response(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
    ) -> Result<Response, AppError> {
        self.request_download(mount_id, path, 0, false).await
    }

    async fn request_download(
        &self,
        mount_id: &MountId,
        path: &RemotePath,
        offset: u64,
        trace: bool,
    ) -> Result<Response, AppError> {
        let mut url = self.content_mount_endpoint(mount_id, &["files", "get"])?;
        url.query_pairs_mut().append_pair("path", path.as_str());
        let mut request = self.content_request(Method::GET, url).await?;
        if offset > 0 {
            request = request.header(header::RANGE, format!("bytes={offset}-"));
        }
        // Only the wait for the headers is bounded here; the body is read with
        // `next_body_chunk`, which bounds each gap between chunks instead.
        let operation = if offset > 0 {
            "download_range"
        } else {
            "download"
        };
        let send = async {
            Ok(tokio::time::timeout(BODY_STALL_TIMEOUT, request.send())
                .await
                .map_err(|_| AppError::NetworkStalled)??)
        };
        let response = if trace {
            self.trace_response(operation, send).await?
        } else {
            send.await?
        };
        Self::expect_status(response, &[StatusCode::OK, StatusCode::PARTIAL_CONTENT])
    }

    async fn send(
        &self,
        operation: &'static str,
        request: RequestBuilder,
    ) -> Result<Response, AppError> {
        self.trace_response(operation, async { Ok(request.send().await?) })
            .await
    }

    async fn trace_response(
        &self,
        operation: &'static str,
        request: impl Future<Output = Result<Response, AppError>>,
    ) -> Result<Response, AppError> {
        // Only fixed operation labels and status codes are logged. A request or
        // response may contain credentials even in its URL, headers or error text.
        let span = self
            .logger
            .as_ref()
            .and_then(|logger| logger.span("network", operation, None, Map::new()));
        let result = request.await;
        if let Some(span) = span {
            let mut fields = Map::new();
            if let Ok(response) = &result {
                let status = response.status();
                fields.insert("httpStatus".to_owned(), status.as_u16().into());
                let error = (status.is_client_error() || status.is_server_error())
                    .then(|| AppError::from_status(status));
                span.finish(error.as_ref(), fields);
            } else {
                span.finish(result.as_ref().err(), fields);
            }
        }
        result
    }

    async fn authenticated_request(
        &self,
        method: Method,
        url: Url,
    ) -> Result<reqwest::RequestBuilder, AppError> {
        Ok(self
            .content_request(method, url)
            .await?
            .timeout(METADATA_TIMEOUT))
    }

    /// A request whose body can be arbitrarily large, so it gets no total timeout.
    async fn content_request(
        &self,
        method: Method,
        url: Url,
    ) -> Result<reqwest::RequestBuilder, AppError> {
        let session = self.session.read().await;
        let session = session.as_ref().ok_or(AppError::NotAuthenticated)?;
        let authorization = format!("Token token={}", session.token);
        Ok(self
            .client
            .request(method, url)
            .header(header::AUTHORIZATION, authorization))
    }

    fn endpoint(&self, segments: &[&str]) -> Result<Url, AppError> {
        let mut url = self.base_url.clone();
        url.set_path("");
        let mut path = url
            .path_segments_mut()
            .map_err(|_| AppError::Initialization)?;
        path.clear();
        path.extend(segments.iter().copied());
        drop(path);
        Ok(url)
    }

    fn mount_endpoint(&self, mount_id: &MountId, tail: &[&str]) -> Result<Url, AppError> {
        let mut segments = vec!["api", "v2", "mounts", mount_id.as_str()];
        segments.extend_from_slice(tail);
        self.endpoint(&segments)
    }

    fn content_mount_endpoint(&self, mount_id: &MountId, tail: &[&str]) -> Result<Url, AppError> {
        let mut segments = vec!["content", "api", "v2", "mounts", mount_id.as_str()];
        segments.extend_from_slice(tail);
        self.endpoint(&segments)
    }

    fn expect_status(response: Response, expected: &[StatusCode]) -> Result<Response, AppError> {
        if expected.contains(&response.status()) {
            Ok(response)
        } else {
            Err(AppError::from_status(response.status()))
        }
    }

    async fn decode_json<T: serde::de::DeserializeOwned>(
        &self,
        response: Response,
    ) -> Result<T, AppError> {
        let decode = async {
            let bytes = response.bytes().await?;
            serde_json::from_slice(&bytes).map_err(AppError::Decode)
        };
        if let Some(logger) = &self.logger {
            logger
                .trace("network", "decode_json_response", None, decode)
                .await
        } else {
            decode.await
        }
    }
}

fn account_scope(email: &str, user_id: Option<&str>) -> String {
    if let Some(user_id) = user_id.filter(|value| !value.is_empty()) {
        return format!("user:{user_id}");
    }
    let mut hasher = DefaultHasher::new();
    email.trim().to_lowercase().hash(&mut hasher);
    format!("email:{:016x}", hasher.finish())
}

#[cfg(test)]
mod tests {
    use httpmock::{Method::DELETE, Method::GET, Method::POST, Method::PUT, MockServer};
    use serde_json::json;

    use super::{KoofrApi, Session, account_scope};
    use crate::{
        error::AppError,
        file_ops::{MountId, RemoteName, RemotePath},
        logging::{AppLogger, LogConfig},
        settings::LogLevel,
    };

    #[tokio::test]
    async fn empty_folder_removal_keeps_server_conditions_and_propagates_conflict() {
        let server = MockServer::start_async().await;
        let condition = server
            .mock_async(|when, then| {
                when.method(DELETE)
                    .path("/api/v2/mounts/native/files/remove")
                    .query_param("path", "/folder")
                    .query_param("removeIfEmpty", "")
                    .query_param("removeIfModified", "123");
                then.status(409);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).unwrap();
        api.set_test_session("test-token").await;
        let mount = MountId::parse("native".into()).unwrap();
        let path = RemotePath::parse("/folder".into()).unwrap();
        assert!(matches!(
            api.delete_empty_folder(&mount, &path, 123).await,
            Err(AppError::Conflict)
        ));
        condition.assert_async().await;
    }

    #[tokio::test]
    async fn debug_request_log_correlates_stages_and_redacts_request_and_response() {
        let directory =
            std::env::temp_dir().join(format!("koofr-api-log-{}", uuid::Uuid::new_v4()));
        let logger = AppLogger::initialize(LogConfig {
            directory: directory.clone(),
            level: LogLevel::Debug,
            retention_days: 7,
            max_file_bytes: 64 * 1024,
        })
        .expect("start logger");
        let server = MockServer::start_async().await;
        let api = KoofrApi::new(&server.base_url())
            .expect("mock api")
            .with_logger(logger);
        api.set_test_session("private-session-token").await;
        let response = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/mounts/private-mount/files/list")
                    .query_param("path", "/private-folder")
                    .header("authorization", "Token token=private-session-token");
                then.status(200)
                    .json_body(json!({ "files": "private-response-body" }));
            })
            .await;
        let mount = MountId::parse("private-mount".to_owned()).expect("valid mount");
        let path = RemotePath::parse("/private-folder".to_owned()).expect("valid path");
        assert!(matches!(
            api.list_files(&mount, &path).await,
            Err(AppError::Decode(_))
        ));
        response.assert_async().await;

        let path = directory.join("suitcase.jsonl");
        let payload = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let payload = std::fs::read_to_string(&path).unwrap_or_default();
                if payload.contains("invalid_response") && payload.ends_with('\n') {
                    break payload;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("wait for the log writer");
        let request = payload
            .lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).expect("valid log event"))
            .filter(|record| record["fields"]["operation"] == "list_files")
            .collect::<Vec<_>>();
        assert_eq!(request.len(), 2);
        assert_eq!(request[0]["event"], "operation_started");
        assert_eq!(request[1]["event"], "operation_finished");
        assert_eq!(
            request[0]["fields"]["operationId"],
            request[1]["fields"]["operationId"]
        );
        assert_eq!(request[1]["fields"]["httpStatus"], 200);
        assert!(request[1]["fields"]["elapsedMs"].is_number());
        assert!(!payload.contains("private-"));
        std::fs::remove_dir_all(directory).expect("remove test logs");
    }

    #[tokio::test]
    async fn exchanges_an_app_password_for_an_in_memory_token() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(POST).path("/token").json_body(json!({
                    "email": "person@example.com",
                    "password": "app-password"
                }));
                then.status(200)
                    .header("x-user-id", "user-1")
                    .json_body(json!({ "token": "session-token" }));
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");

        let session = api
            .authenticate("person@example.com", "app-password")
            .await
            .expect("authenticate");

        mock.assert_async().await;
        assert!(session.authenticated);
        assert_eq!(session.user_id.as_deref(), Some("user-1"));
        let current_session = api.session.read().await;
        assert_eq!(
            current_session
                .as_ref()
                .map(|session| session.token.as_str()),
            Some("session-token")
        );
        assert_eq!(
            api.recovery_scope().await.expect("account recovery scope"),
            "user:user-1"
        );
    }

    #[test]
    fn fallback_account_scope_is_stable_without_storing_the_plain_email() {
        let first = account_scope(" Person@Example.com ", None);
        let second = account_scope("person@example.com", None);

        assert_eq!(first, second);
        assert!(!first.contains("person@example.com"));
    }

    #[test]
    fn fallback_account_scope_matches_the_value_stored_by_earlier_versions() {
        // Sync pairs, checkpoints and download history are keyed by this value. If
        // the standard library ever changes `DefaultHasher`, existing data would be
        // orphaned silently; this test makes that change visible instead.
        assert_eq!(
            account_scope("person@example.com", None),
            "email:4a54d01d10ec1c35"
        );
    }

    #[tokio::test]
    async fn reports_invalid_credentials_without_creating_a_session() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(POST).path("/token");
                then.status(401);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");

        let error = api
            .authenticate("person@example.com", "wrong-password")
            .await
            .expect_err("reject invalid credentials");

        mock.assert_async().await;
        assert!(matches!(error, AppError::AuthenticationFailed));
        assert!(!api.session_info().await.authenticated);
    }

    #[tokio::test]
    async fn reports_login_rate_limiting_without_retrying() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(POST).path("/token");
                then.status(429).body("private synthetic response");
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");

        let error = api
            .authenticate("person@example.invalid", "synthetic-test-password")
            .await
            .expect_err("respect the login rate limit");

        assert!(matches!(error, AppError::AuthenticationRateLimited));
        assert_eq!(error.safe_log_fields()["httpStatus"], 429);
        let command_error = crate::error::CommandError::from(error);
        assert_eq!(command_error.code, "authentication_rate_limited");
        assert!(command_error.diagnostic.is_none());
        assert!(!api.session_info().await.authenticated);
        mock.assert_calls_async(1).await;
    }

    #[tokio::test]
    async fn maps_mount_list_request_and_response() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/mounts")
                    .header("authorization", "Token token=test-token");
                then.status(200).json_body(json!({
                    "mounts": [{
                        "id": "mount_1",
                        "name": "Koofr",
                        "type": "device",
                        "spaceTotal": 1000,
                        "spaceUsed": 250,
                        "online": true,
                        "isPrimary": true,
                        "isShared": false
                    }]
                }));
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        let mounts = api.list_mounts().await.expect("list mounts");

        mock.assert_async().await;
        assert_eq!(mounts.len(), 1);
        assert_eq!(mounts[0].id, "mount_1");
        assert!(mounts[0].is_primary);
        assert_eq!(mounts[0].space_used, 250);
    }

    #[tokio::test]
    async fn maps_list_files_request_and_response() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/mounts/mount_1/files/list")
                    .query_param("path", "/资料")
                    .header("authorization", "Token token=test-token");
                then.status(200).json_body(json!({
                    "files": [{
                        "name": "计划.txt",
                        "type": "file",
                        "modified": 123,
                        "size": 42,
                        "contentType": "text/plain",
                        "hash": "test-hash"
                    }]
                }));
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        let files = api
            .list_files(
                &MountId::parse("mount_1".to_owned()).expect("mount id"),
                &RemotePath::parse("/资料".to_owned()).expect("remote path"),
            )
            .await
            .expect("list files");

        mock.assert_async().await;
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "/资料/计划.txt");
    }

    #[tokio::test]
    async fn sends_conditional_delete_identity_parameters() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(DELETE)
                    .path("/api/v2/mounts/mount_1/files/remove")
                    .query_param("path", "/docs/a.txt")
                    .query_param("removeIfHash", "hash-a")
                    .query_param("removeIfSize", "42")
                    .query_param("removeIfModified", "123")
                    .header("authorization", "Token token=test-token");
                then.status(200);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        api.delete_conditional(
            &MountId::parse("mount_1".to_owned()).unwrap(),
            &RemotePath::parse("/docs/a.txt".to_owned()).unwrap(),
            Some(("hash-a", 42, 123)),
        )
        .await
        .expect("conditional delete");
        mock.assert_async().await;
    }

    #[tokio::test]
    async fn sends_conditional_upload_identity_and_modified_time() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(POST)
                    .path("/content/api/v2/mounts/mount_1/files/put")
                    .query_param("path", "/docs")
                    .query_param("filename", "a.txt")
                    .query_param("autorename", "false")
                    .query_param("modified", "456")
                    .query_param("overwrite", "true")
                    .query_param("overwriteIfHash", "old-hash")
                    .query_param("overwriteIfSize", "42")
                    .query_param("overwriteIfModified", "123")
                    .header("authorization", "Token token=test-token");
                then.status(200).json_body(json!({
                    "name": "a.txt",
                    "type": "file",
                    "modified": 456,
                    "size": 4,
                    "hash": "new-hash"
                }));
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        api.upload_conditional(
            &MountId::parse("mount_1".to_owned()).unwrap(),
            &RemotePath::parse("/docs".to_owned()).unwrap(),
            &RemoteName::parse("a.txt".to_owned()).unwrap(),
            reqwest::Body::from("data"),
            4,
            Some(("old-hash", 42, 123)),
            456,
        )
        .await
        .expect("conditional upload");
        mock.assert_async().await;
    }

    #[tokio::test]
    async fn maps_recent_search_request_and_locations() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/search")
                    .query_param("limit", "1000")
                    .query_param("offset", "0")
                    .query_param("sortField", "mtime")
                    .query_param("sortDir", "desc")
                    .query_param("mountId", "")
                    .query_param("path", "")
                    .header("authorization", "Token token=test-token");
                then.status(200).json_body(json!({
                    "hits": [{
                        "mountId": "mount_1",
                        "name": "recent.txt",
                        "type": "file",
                        "modified": 123,
                        "size": 42,
                        "contentType": "text/plain",
                        "hash": "hash",
                        "path": "/docs/recent.txt"
                    }],
                    "mounts": {
                        "mount_1": { "id": "mount_1", "name": "Koofr", "type": "device" }
                    }
                }));
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        let files = api.list_recent().await.expect("list recent files");

        mock.assert_async().await;
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].mount_id, "mount_1");
        assert_eq!(files[0].mount_name, "Koofr");
        assert_eq!(files[0].path, "/docs/recent.txt");
    }

    #[tokio::test]
    async fn searches_account_index_and_pages_in_a_mount() {
        let server = MockServer::start_async().await;
        let hits = (0..100)
            .map(|index| {
                json!({
                    "mountId": if index % 2 == 0 { "mount_1" } else { "mount_2" },
                    "name": format!("项目{index}.pdf"),
                    "type": "file",
                    "modified": 123,
                    "size": 42,
                    "path": format!("/工作/项目{index}.pdf"),
                    "hash": null,
                })
            })
            .collect::<Vec<_>>();
        let global = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/search")
                    .header("authorization", "Token token=test-token")
                    .query_param("query", "项目 ")
                    .query_param("limit", "100")
                    .query_param("offset", "0")
                    .query_param("mountId", "")
                    .query_param("path", "");
                then.status(200).json_body(json!({ "hits": hits, "mounts": {
                    "mount_2": { "id": "mount_2", "name": "Drive", "type": "device" }
                }}));
            })
            .await;
        let scoped = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/search")
                    .query_param("query", "   ")
                    .query_param("offset", "100")
                    .query_param("mountId", "mount_2")
                    .query_param("path", "/工作");
                then.status(200).json_body(json!({ "hits": [] }));
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        api.set_test_session("test-token").await;
        let page = api
            .search_files("项目", None, None, 0)
            .await
            .expect("search all mounts");
        assert_eq!(page.next_offset, Some(100));
        assert_eq!(page.files[1].mount_name, "Drive");
        assert_eq!(page.files[1].path, "/工作/项目1.pdf");
        let mount = MountId::parse("mount_2".to_owned()).expect("mount");
        let folder = RemotePath::parse("/工作".to_owned()).expect("folder");
        let page = api
            .search_files("", Some(&mount), Some(&folder), 100)
            .await
            .expect("search folder");
        assert!(page.files.is_empty());
        assert_eq!(page.next_offset, None);
        global.assert_async().await;
        scoped.assert_async().await;
    }

    #[tokio::test]
    async fn maps_shared_items_and_direction() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/shared")
                    .header("authorization", "Token token=test-token");
                then.status(200).json_body(json!({
                    "files": [{
                        "name": "Team folder",
                        "type": "dir",
                        "modified": 123,
                        "size": 0,
                        "mount": {
                            "id": "shared_1",
                            "name": "Team folder",
                            "type": "shared",
                            "isShared": true
                        }
                    }]
                }));
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        let files = api.list_shared().await.expect("list shared files");

        mock.assert_async().await;
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "/");
        assert_eq!(files[0].share_direction.as_deref(), Some("received"));
    }

    #[tokio::test]
    async fn maps_trash_list_request_and_response() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v2/trash")
                    .query_param("pageSize", "1000")
                    .query_param("sortField", "deleted")
                    .query_param("sortDir", "desc")
                    .header("authorization", "Token token=test-token");
                then.status(200).json_body(json!({
                    "files": [{
                        "id": 1,
                        "mountId": "mount_1",
                        "path": "/deleted.txt",
                        "name": "deleted.txt",
                        "deleted": 1784109600000_i64,
                        "size": 42,
                        "contentType": "text/plain"
                    }],
                    "mounts": {
                        "mount_1": { "id": "mount_1", "name": "Koofr", "type": "device" }
                    },
                    "retentionDays": 30,
                    "pageInfo": { "cursor": null }
                }));
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        let trash = api.list_trash().await.expect("list trash");

        mock.assert_async().await;
        assert_eq!(trash.retention_days, 30);
        assert_eq!(trash.items[0].version_id, "1");
        assert_eq!(trash.items[0].mount_name, "Koofr");
    }

    #[tokio::test]
    async fn restores_selected_trash_paths() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(POST)
                    .path("/api/v2/trash/undelete")
                    .header("authorization", "Token token=test-token")
                    .json_body(json!({
                        "files": [{ "mountId": "mount_1", "path": "/deleted.txt" }]
                    }));
                then.status(202);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        api.restore_trash(&[(
            MountId::parse("mount_1".to_owned()).expect("mount id"),
            RemotePath::parse("/deleted.txt".to_owned()).expect("remote path"),
        )])
        .await
        .expect("restore trash");

        mock.assert_async().await;
    }

    #[tokio::test]
    async fn permanently_empties_trash() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(DELETE)
                    .path("/api/v2/trash")
                    .header("authorization", "Token token=test-token");
                then.status(204);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        api.empty_trash().await.expect("empty trash");

        mock.assert_async().await;
    }

    #[tokio::test]
    async fn requires_a_session_before_requests() {
        let server = MockServer::start_async().await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        let result = api.list_mounts().await;
        assert!(matches!(
            result,
            Err(crate::error::AppError::NotAuthenticated)
        ));
    }

    #[tokio::test]
    async fn maps_move_request_without_concatenating_unchecked_paths() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(PUT)
                    .path("/api/v2/mounts/mount_1/files/move")
                    .query_param("path", "/source.txt")
                    .header("authorization", "Token token=test-token")
                    .json_body(json!({
                        "toMountId": "mount_2",
                        "toPath": "/target/source.txt"
                    }));
                then.status(200);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        api.move_to(
            &MountId::parse("mount_1".to_owned()).expect("source mount"),
            &RemotePath::parse("/source.txt".to_owned()).expect("source path"),
            &MountId::parse("mount_2".to_owned()).expect("destination mount"),
            &RemotePath::parse("/target/source.txt".to_owned()).expect("destination path"),
        )
        .await
        .expect("move entry");

        mock.assert_async().await;
    }

    #[tokio::test]
    async fn requests_a_download_from_the_confirmed_byte_offset() {
        let server = MockServer::start_async().await;
        let mock = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/content/api/v2/mounts/mount_1/files/get")
                    .query_param("path", "/large.bin")
                    .header("authorization", "Token token=test-token")
                    .header("range", "bytes=1048576-");
                then.status(206)
                    .header("content-range", "bytes 1048576-2097151/2097152")
                    .body(vec![0_u8; 16]);
            })
            .await;
        let api = KoofrApi::new(&server.base_url()).expect("create API client");
        *api.session.write().await = Some(Session {
            token: "test-token".to_owned(),
            user_id: None,
        });

        let response = api
            .download_response_from(
                &MountId::parse("mount_1".to_owned()).expect("mount id"),
                &RemotePath::parse("/large.bin".to_owned()).expect("remote path"),
                1_048_576,
            )
            .await
            .expect("request range");

        mock.assert_async().await;
        assert_eq!(response.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    }
}
