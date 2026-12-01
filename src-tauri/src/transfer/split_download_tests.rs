use httpmock::{Method::GET, Mock, MockServer};
use serde_json::json;

use super::*;
use crate::transfer::TransferCheckpointStore;

const PACKAGE: &str = "/Renamed package";
const GET_FILE: &str = "/content/api/v2/mounts/mount_1/files/get";

fn digest(bytes: &[u8]) -> String {
    encode_sha256(&Sha256::digest(bytes))
}

fn manifest() -> SplitManifest {
    SplitManifest::new(
        "原文件.bin".to_owned(),
        8,
        4,
        digest(b"abcdefgh"),
        vec![
            SplitPart::new(0, 4, digest(b"abcd")),
            SplitPart::new(1, 4, digest(b"efgh")),
        ],
    )
    .unwrap()
}

async fn serve_manifest<'a>(server: &'a MockServer, manifest: &SplitManifest) -> Mock<'a> {
    server
        .mock_async(|when, then| {
            when.method(GET)
                .path(GET_FILE)
                .query_param("path", format!("{PACKAGE}/{MANIFEST_NAME}"));
            then.status(200).body(serde_json::to_vec(manifest).unwrap());
        })
        .await
}

struct Fixture {
    directory: PathBuf,
    api: KoofrApi,
    manager: TransferManager,
    mount: MountId,
    path: RemotePath,
    cancel: CancellationToken,
}

impl Fixture {
    async fn new(server: &MockServer) -> Self {
        let directory =
            std::env::temp_dir().join(format!("suitcase-split-restore-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        let api = KoofrApi::new(&server.base_url()).unwrap();
        api.set_test_session("test-session").await;
        Self {
            directory,
            api,
            manager: TransferManager::default(),
            mount: MountId::parse("mount_1".to_owned()).unwrap(),
            path: RemotePath::parse(PACKAGE.to_owned()).unwrap(),
            cancel: CancellationToken::new(),
        }
    }

    async fn checkpoint(&self, manifest: &SplitManifest, staged: &[u8]) -> SplitDownloadCheckpoint {
        let (_, package) = decode_manifest(&serde_json::to_vec(manifest).unwrap()).unwrap();
        let transfer_id = uuid::Uuid::new_v4().to_string();
        let local_path = self.directory.join(&package.file_name);
        let partial_path = partial_path(&local_path, &transfer_id).unwrap();
        tokio::fs::write(&partial_path, staged).await.unwrap();
        SplitDownloadCheckpoint {
            transfer_id,
            owner_id: "owner-1".to_owned(),
            mount_id: self.mount.as_str().to_owned(),
            package_path: self.path.as_str().to_owned(),
            local_path,
            partial_path,
            package,
            resume_allowed: true,
            retained_at: 0,
        }
    }

    async fn restore(
        &self,
        checkpoint: &SplitDownloadCheckpoint,
    ) -> Result<TransferResult, AppError> {
        RestoreParts {
            api: &self.api,
            manager: &self.manager,
            mount: &self.mount,
            path: &self.path,
            transfer_id: &checkpoint.transfer_id,
            cancel: &self.cancel,
        }
        .attempt(checkpoint, None, &mut None, |_, _, _| {})
        .await
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.directory).unwrap();
    }
}

#[tokio::test]
async fn recognizes_a_renamed_package_only_if_all_declared_parts_are_present() {
    let server = MockServer::start_async().await;
    let fixture = Fixture::new(&server).await;
    let manifest = manifest();
    let _manifest = serve_manifest(&server, &manifest).await;
    let list = server
        .mock_async(|when, then| {
            when.method(GET)
                .path("/api/v2/mounts/mount_1/files/list")
                .query_param("path", PACKAGE);
            then.status(200).json_body(json!({"files": [
                {"name": MANIFEST_NAME, "type": "file", "modified": 0, "size": 400},
                {"name": manifest.parts[0].file_name(), "type": "file", "modified": 0, "size": 4},
                {"name": manifest.parts[1].file_name(), "type": "file", "modified": 0, "size": 4}
            ]}));
        })
        .await;

    let entries = fixture
        .api
        .list_files(&fixture.mount, &fixture.path)
        .await
        .unwrap();
    let (_, package) = listed_split_package(&fixture.api, &fixture.mount, &fixture.path, &entries)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(package.file_name, "原文件.bin");
    assert_eq!(package.total_bytes, 8);

    list.delete_async().await;
    let _incomplete_list = server
        .mock_async(|when, then| {
            when.method(GET)
                .path("/api/v2/mounts/mount_1/files/list")
                .query_param("path", PACKAGE);
            then.status(200).json_body(json!({"files": [
                {"name": manifest.parts[0].file_name(), "type": "file", "modified": 0, "size": 4}
            ]}));
        })
        .await;
    let entries = fixture
        .api
        .list_files(&fixture.mount, &fixture.path)
        .await
        .unwrap();
    assert!(
        listed_split_package(&fixture.api, &fixture.mount, &fixture.path, &entries)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test]
async fn resumes_a_saved_part_and_publishes_verified_bytes_without_overwriting() {
    let server = MockServer::start_async().await;
    let fixture = Fixture::new(&server).await;
    let manifest = manifest();
    let checkpoint = fixture.checkpoint(&manifest, b"abcdef").await;
    let checkpoints_path = fixture.directory.join("checkpoints.json");
    let stored = TransferCheckpointStore::load(checkpoints_path.clone());
    stored
        .insert(TransferCheckpoint::SplitDownload(checkpoint.clone()))
        .await
        .unwrap();
    let reloaded = TransferCheckpointStore::load(checkpoints_path);
    assert!(reloaded.list("other-owner").await.unwrap().is_empty());
    let snapshots = reloaded.list("owner-1").await.unwrap();
    assert_eq!(snapshots[0].bytes_transferred, 6);
    let progress = snapshots[0].split_progress.unwrap();
    assert_eq!(progress.completed_parts, 1);
    assert_eq!(progress.current_part, Some(2));
    assert_eq!(progress.total_parts, 2);
    let TransferCheckpoint::SplitDownload(checkpoint) =
        reloaded.get(&checkpoint.transfer_id).await.unwrap()
    else {
        panic!("expected a split download checkpoint");
    };
    tokio::fs::write(&checkpoint.local_path, b"already here")
        .await
        .unwrap();
    let _manifest = serve_manifest(&server, &manifest).await;
    let part = server
        .mock_async(|when, then| {
            when.method(GET)
                .path(GET_FILE)
                .header("range", "bytes=2-")
                .query_param(
                    "path",
                    format!("{PACKAGE}/{}", manifest.parts[1].file_name()),
                );
            then.status(206)
                .header("content-range", "bytes 2-3/4")
                .body("gh");
        })
        .await;
    let result = fixture.restore(&checkpoint).await.unwrap();

    part.assert_async().await;
    let published = result.local_path.unwrap();
    assert_eq!(published.file_name().unwrap(), "原文件 (2).bin");
    assert_eq!(result.integrity_status, IntegrityStatus::Verified);
    assert_eq!(tokio::fs::read(published).await.unwrap(), b"abcdefgh");
    assert_eq!(
        tokio::fs::read(&checkpoint.local_path).await.unwrap(),
        b"already here"
    );
    assert!(!checkpoint.partial_path.exists());
}

#[tokio::test]
async fn unavailable_download_folder_can_be_listed_expired_or_discarded_without_touching_files() {
    let server = MockServer::start_async().await;
    let fixture = Fixture::new(&server).await;
    let manifest = manifest();
    let destination = fixture.directory.join("download");
    tokio::fs::create_dir(&destination).await.unwrap();
    let first = fixture.checkpoint(&manifest, b"abcd").await;
    let second = fixture.checkpoint(&manifest, b"abcdef").await;
    let store = TransferCheckpointStore::load(fixture.directory.join("checkpoints.json"));
    let mut checkpoints = [first, second];
    for checkpoint in &mut checkpoints {
        checkpoint.local_path = destination.join(&checkpoint.package.file_name);
        let staging = partial_path(&checkpoint.local_path, &checkpoint.transfer_id).unwrap();
        tokio::fs::rename(&checkpoint.partial_path, &staging)
            .await
            .unwrap();
        checkpoint.partial_path = staging;
        store
            .insert(TransferCheckpoint::SplitDownload(checkpoint.clone()))
            .await
            .unwrap();
    }
    let [expired, discarded] = &checkpoints;
    store.mark_failed(&expired.transfer_id, true).await.unwrap();
    let moved = fixture.directory.join("offline");
    tokio::fs::rename(&destination, &moved).await.unwrap();

    let listed = store.list("owner-1").await.unwrap();
    assert_eq!(listed.len(), 2);
    assert!(listed.iter().all(|item| item.bytes_transferred == 0));
    assert!(partial_length(expired).await.is_err());
    assert_eq!(store.cleanup_expired(0, &fixture.manager).await.unwrap(), 1);
    assert!(store.get(&expired.transfer_id).await.is_err());

    tokio::fs::write(&destination, b"replacement")
        .await
        .unwrap();
    assert!(
        super::super::discard_checkpoint(&store, &discarded.transfer_id, "owner-1")
            .await
            .unwrap()
    );
    assert!(store.reserved_download_targets().await.is_empty());
    assert_eq!(tokio::fs::read(&destination).await.unwrap(), b"replacement");
    for checkpoint in &checkpoints {
        assert!(
            moved
                .join(checkpoint.partial_path.file_name().unwrap())
                .is_file()
        );
    }
}

#[tokio::test]
async fn first_attempt_uses_the_manifest_already_validated_during_preparation() {
    let server = MockServer::start_async().await;
    let fixture = Fixture::new(&server).await;
    let manifest = manifest();
    let checkpoint = fixture.checkpoint(&manifest, b"").await;
    tokio::fs::remove_file(&checkpoint.partial_path)
        .await
        .unwrap();
    for (part, body) in manifest.parts.iter().zip(["abcd", "efgh"]) {
        server
            .mock_async(|when, then| {
                when.method(GET)
                    .path(GET_FILE)
                    .query_param("path", format!("{PACKAGE}/{}", part.file_name()));
                then.status(200).body(body);
            })
            .await;
    }
    let restore = RestoreParts {
        api: &fixture.api,
        manager: &fixture.manager,
        mount: &fixture.mount,
        path: &fixture.path,
        transfer_id: &checkpoint.transfer_id,
        cancel: &fixture.cancel,
    };
    let result = restore
        .attempt(&checkpoint, Some(manifest), &mut None, |_, _, _| {})
        .await
        .unwrap();
    assert_eq!(result.integrity_status, IntegrityStatus::Verified);
}

#[test]
fn an_omitted_listing_size_is_distinct_from_a_known_incorrect_size() {
    let manifest = manifest();
    let mut entries: Vec<FileInfo> = serde_json::from_value(json!([
        {"name": manifest.parts[0].file_name(), "type": "file", "modified": 0, "size": null},
        {"name": manifest.parts[1].file_name(), "type": "file", "modified": 0, "size": 4},
    ]))
    .unwrap();
    assert!(split_parts_match(&manifest, &entries));
    entries[0].size = 3;
    assert!(!split_parts_match(&manifest, &entries));
}

#[tokio::test]
async fn a_full_response_restarts_only_the_current_part() {
    let server = MockServer::start_async().await;
    let fixture = Fixture::new(&server).await;
    let manifest = manifest();
    let checkpoint = fixture.checkpoint(&manifest, b"abcd!!").await;
    let _manifest = serve_manifest(&server, &manifest).await;
    let part = server
        .mock_async(|when, then| {
            when.method(GET)
                .path(GET_FILE)
                .header("range", "bytes=2-")
                .query_param(
                    "path",
                    format!("{PACKAGE}/{}", manifest.parts[1].file_name()),
                );
            then.status(200).body("efgh");
        })
        .await;
    let result = fixture.restore(&checkpoint).await.unwrap();
    part.assert_async().await;
    assert_eq!(
        tokio::fs::read(result.local_path.unwrap()).await.unwrap(),
        b"abcdefgh"
    );
}

#[tokio::test]
async fn a_short_response_leaves_the_written_bytes_for_the_next_attempt() {
    let server = MockServer::start_async().await;
    let fixture = Fixture::new(&server).await;
    let manifest = manifest();
    let checkpoint = fixture.checkpoint(&manifest, b"").await;
    tokio::fs::remove_file(&checkpoint.partial_path)
        .await
        .unwrap();
    let _manifest = serve_manifest(&server, &manifest).await;
    let first = server
        .mock_async(|when, then| {
            when.method(GET).path(GET_FILE).query_param(
                "path",
                format!("{PACKAGE}/{}", manifest.parts[0].file_name()),
            );
            then.status(200).body("abcd");
        })
        .await;
    let short = server
        .mock_async(|when, then| {
            when.method(GET).path(GET_FILE).query_param(
                "path",
                format!("{PACKAGE}/{}", manifest.parts[1].file_name()),
            );
            then.status(200).body("ef");
        })
        .await;
    assert!(matches!(
        fixture.restore(&checkpoint).await,
        Err(AppError::IncompleteTransfer)
    ));
    assert_eq!(
        tokio::fs::read(&checkpoint.partial_path).await.unwrap(),
        b"abcdef"
    );
    assert!(!checkpoint.local_path.exists());

    short.delete_async().await;
    let last = server
        .mock_async(|when, then| {
            when.method(GET)
                .path(GET_FILE)
                .header("range", "bytes=2-")
                .query_param(
                    "path",
                    format!("{PACKAGE}/{}", manifest.parts[1].file_name()),
                );
            then.status(206)
                .header("content-range", "bytes 2-3/4")
                .body("gh");
        })
        .await;
    let result = fixture.restore(&checkpoint).await.unwrap();
    first.assert_async().await;
    last.assert_async().await;
    assert_eq!(
        tokio::fs::read(result.local_path.unwrap()).await.unwrap(),
        b"abcdefgh"
    );
}

#[tokio::test]
async fn corrupt_part_or_full_hash_cannot_publish_a_file() {
    let server = MockServer::start_async().await;
    let fixture = Fixture::new(&server).await;
    let mut manifest = manifest();
    manifest.file_sha256 = digest(b"wrong full hash");
    let checkpoint = fixture.checkpoint(&manifest, b"abcdZZZZ").await;
    let _manifest = serve_manifest(&server, &manifest).await;

    assert!(matches!(
        fixture.restore(&checkpoint).await,
        Err(AppError::Integrity)
    ));
    assert!(!checkpoint.local_path.exists());
    assert_eq!(
        tokio::fs::read(&checkpoint.partial_path).await.unwrap(),
        b"abcd"
    );
    tokio::fs::write(&checkpoint.partial_path, b"abcdefgh")
        .await
        .unwrap();

    assert!(matches!(
        fixture.restore(&checkpoint).await,
        Err(AppError::SplitFileIntegrity)
    ));
    assert!(!checkpoint.local_path.exists());
}

#[tokio::test]
async fn a_replaced_manifest_cannot_reuse_the_staged_bytes() {
    let server = MockServer::start_async().await;
    let fixture = Fixture::new(&server).await;
    let mut manifest = manifest();
    let checkpoint = fixture.checkpoint(&manifest, b"abcdef").await;
    manifest.file_name = "other.bin".to_owned();
    let _manifest = serve_manifest(&server, &manifest).await;

    assert!(matches!(
        fixture.restore(&checkpoint).await,
        Err(AppError::InvalidInput("split package changed"))
    ));
    assert_eq!(
        tokio::fs::read(&checkpoint.partial_path).await.unwrap(),
        b"abcdef"
    );
    assert!(!checkpoint.local_path.exists());
}

#[test]
fn remote_manifest_cannot_choose_a_local_path_or_device() {
    for name in [
        r"..\outside.bin",
        "D:secret",
        "NUL.txt",
        "COM¹.txt",
        "file. ",
    ] {
        let mut manifest = manifest();
        manifest.file_name = name.to_owned();
        assert!(
            decode_manifest(&serde_json::to_vec(&manifest).unwrap()).is_err(),
            "{name}"
        );
    }
}
