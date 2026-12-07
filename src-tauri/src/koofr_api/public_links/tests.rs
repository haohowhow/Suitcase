use httpmock::{Method::DELETE, Method::GET, Method::POST, Method::PUT, MockServer};
use serde_json::json;

use super::super::{KoofrApi, PublicLinkKind, Session};
use crate::{
    error::AppError,
    file_ops::{MountId, RemotePath},
};

async fn authenticated_api(server: &MockServer) -> KoofrApi {
    let api = KoofrApi::new(&server.base_url()).expect("create API client");
    *api.session.write().await = Some(Session {
        token: "test-token".to_owned(),
        user_id: None,
    });
    api
}

#[tokio::test]
async fn lists_download_and_upload_links_for_a_mount() {
    // Given
    let server = MockServer::start_async().await;
    let download_mock = server
        .mock_async(|when, then| {
            when.method(GET)
                .path("/api/v2.1/mounts/mount_1/links")
                .header("authorization", "Token token=test-token");
            then.status(200).json_body(json!({
                "links": [{
                    "id": "download_1",
                    "name": "report.pdf",
                    "path": "/report.pdf",
                    "counter": 3,
                    "url": "https://app.koofr.net/links/download_1",
                    "shortUrl": "https://k00.fr/report",
                    "hasPassword": false
                }]
            }));
        })
        .await;
    let upload_mock = server
        .mock_async(|when, then| {
            when.method(GET)
                .path("/api/v2.1/mounts/mount_1/receivers")
                .header("authorization", "Token token=test-token");
            then.status(200).json_body(json!({
                "receivers": [{
                    "id": "upload_1",
                    "name": "incoming",
                    "path": "/incoming/",
                    "counter": "2",
                    "url": "https://app.koofr.net/receive/upload_1",
                    "shortUrl": "https://k00.fr/incoming",
                    "hasPassword": true
                }]
            }));
        })
        .await;
    let api = authenticated_api(&server).await;

    // When
    let links = api
        .list_public_links(&MountId::parse("mount_1".to_owned()).expect("mount id"))
        .await
        .expect("list public links");

    // Then
    download_mock.assert_async().await;
    upload_mock.assert_async().await;
    assert_eq!(links.len(), 2);
    assert_eq!(links[0].id, "download_1");
    assert_eq!(links[0].kind, PublicLinkKind::Download);
    assert_eq!(links[1].id, "upload_1");
    assert_eq!(links[1].kind, PublicLinkKind::Upload);
    assert_eq!(links[1].counter, 2);
    assert!(links[1].has_password);
}

#[tokio::test]
async fn creates_a_receive_link_with_a_directory_path() {
    // Given
    let server = MockServer::start_async().await;
    let mock = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/api/v2.1/mounts/mount_1/receivers")
                .header("authorization", "Token token=test-token")
                .json_body(json!({ "path": "/incoming/" }));
            then.status(201).json_body(json!({
                "id": "upload_1",
                "name": "incoming",
                "path": "/incoming/",
                "counter": 0,
                "url": "https://app.koofr.net/receive/upload_1",
                "shortUrl": "https://k00.fr/incoming",
                "hasPassword": false
            }));
        })
        .await;
    let api = authenticated_api(&server).await;

    // When
    let link = api
        .create_public_link(
            &MountId::parse("mount_1".to_owned()).expect("mount id"),
            &RemotePath::parse("/incoming".to_owned()).expect("remote path"),
            PublicLinkKind::Upload,
        )
        .await
        .expect("create receive link");

    // Then
    mock.assert_async().await;
    assert_eq!(link.id, "upload_1");
    assert_eq!(link.kind, PublicLinkKind::Upload);
}

#[tokio::test]
async fn revokes_the_selected_download_link() {
    // Given
    let server = MockServer::start_async().await;
    let mock = server
        .mock_async(|when, then| {
            when.method(DELETE)
                .path("/api/v2.1/mounts/mount_1/links/download_1")
                .header("authorization", "Token token=test-token");
            then.status(204);
        })
        .await;
    let api = authenticated_api(&server).await;

    // When
    api.delete_public_link(
        &MountId::parse("mount_1".to_owned()).expect("mount id"),
        "download_1",
        PublicLinkKind::Download,
    )
    .await
    .expect("delete public link");

    // Then
    mock.assert_async().await;
}

#[tokio::test]
async fn decodes_validity_password_required_and_empty_password() {
    let server = MockServer::start_async().await;
    let download_mock = server
        .mock_async(|when, then| {
            when.method(GET).path("/api/v2.1/mounts/mount_1/links");
            then.status(200).json_body(json!({
                "links": [
                    {
                        "id": "download_1",
                        "name": "report.pdf",
                        "path": "/report.pdf",
                        "counter": 1,
                        "url": "https://app.koofr.net/links/download_1",
                        "shortUrl": "https://k00.fr/r1",
                        "hasPassword": true,
                        "password": "",
                        "validFrom": 1700000000000u64,
                        "validTo": 1800000000000u64,
                        "passwordRequired": true
                    },
                    {
                        "id": "download_2",
                        "name": "notes.txt",
                        "path": "/notes.txt",
                        "counter": 0,
                        "url": "https://app.koofr.net/links/download_2",
                        "shortUrl": "https://k00.fr/r2",
                        "hasPassword": false,
                        "validFrom": 0,
                        "validTo": null
                    }
                ]
            }));
        })
        .await;
    let upload_mock = server
        .mock_async(|when, then| {
            when.method(GET).path("/api/v2.1/mounts/mount_1/receivers");
            then.status(200).json_body(json!({
                "receivers": [{
                    "id": "upload_1",
                    "name": "incoming",
                    "path": "/incoming/",
                    "counter": "5",
                    "url": "https://app.koofr.net/receive/upload_1",
                    "shortUrl": "https://k00.fr/u1",
                    "hasPassword": false,
                    "validTo": "1900000000000"
                }]
            }));
        })
        .await;
    let api = authenticated_api(&server).await;

    let links = api
        .list_public_links(&MountId::parse("mount_1".to_owned()).expect("mount id"))
        .await
        .expect("list public links");

    download_mock.assert_async().await;
    upload_mock.assert_async().await;
    assert_eq!(links.len(), 3);
    assert_eq!(links[0].valid_from, Some(1_700_000_000_000));
    assert_eq!(links[0].valid_to, Some(1_800_000_000_000));
    assert!(links[0].password_required);
    assert_eq!(links[0].generated_password, None);
    assert_eq!(links[1].valid_from, None);
    assert_eq!(links[1].valid_to, None);
    assert!(!links[1].password_required);
    assert_eq!(links[2].valid_to, Some(1_900_000_000_000));
}

#[tokio::test]
async fn sets_and_clears_validity_on_download_and_upload_links() {
    let server = MockServer::start_async().await;
    let set_download = server
        .mock_async(|when, then| {
            when.method(PUT)
                .path("/api/v2.1/mounts/mount_1/links/download_1/validity")
                .header("authorization", "Token token=test-token")
                .json_body(json!({ "validTo": 1800000000000u64 }));
            then.status(200).json_body(json!({
                "id": "download_1",
                "name": "report.pdf",
                "path": "/report.pdf",
                "counter": 1,
                "url": "https://app.koofr.net/links/download_1",
                "shortUrl": "https://k00.fr/r1",
                "hasPassword": false,
                "validTo": 1800000000000u64
            }));
        })
        .await;
    let clear_upload = server
        .mock_async(|when, then| {
            when.method(PUT)
                .path("/api/v2.1/mounts/mount_1/receivers/upload_1/validity")
                .header("authorization", "Token token=test-token")
                .body("{}");
            then.status(200).json_body(json!({
                "id": "upload_1",
                "name": "incoming",
                "path": "/incoming/",
                "counter": 0,
                "url": "https://app.koofr.net/receive/upload_1",
                "shortUrl": "https://k00.fr/u1",
                "hasPassword": false
            }));
        })
        .await;
    let api = authenticated_api(&server).await;
    let mount_id = MountId::parse("mount_1".to_owned()).expect("mount id");

    let updated_download = api
        .set_public_link_validity(
            &mount_id,
            "download_1",
            PublicLinkKind::Download,
            Some(1_800_000_000_000),
        )
        .await
        .expect("set validity");
    let updated_upload = api
        .set_public_link_validity(&mount_id, "upload_1", PublicLinkKind::Upload, None)
        .await
        .expect("clear validity");

    set_download.assert_async().await;
    clear_upload.assert_async().await;
    assert_eq!(updated_download.valid_to, Some(1_800_000_000_000));
    assert_eq!(updated_upload.valid_to, None);
}

#[tokio::test]
async fn resets_sets_and_removes_public_link_password() {
    let server = MockServer::start_async().await;
    let reset_mock = server
        .mock_async(|when, then| {
            when.method(PUT)
                .path("/api/v2.1/mounts/mount_1/links/download_1/password/reset")
                .header("authorization", "Token token=test-token");
            then.status(200).json_body(json!({
                "id": "download_1",
                "name": "report.pdf",
                "path": "/report.pdf",
                "counter": 1,
                "url": "https://app.koofr.net/links/download_1",
                "shortUrl": "https://k00.fr/r1",
                "hasPassword": true,
                "password": "gen123"
            }));
        })
        .await;
    let set_mock = server
        .mock_async(|when, then| {
            when.method(PUT)
                .path("/api/v2.1/mounts/mount_1/receivers/upload_1/password/set")
                .header("authorization", "Token token=test-token")
                .json_body(json!({ "password": "Custom12" }));
            then.status(200).json_body(json!({
                "id": "upload_1",
                "name": "incoming",
                "path": "/incoming/",
                "counter": 0,
                "url": "https://app.koofr.net/receive/upload_1",
                "shortUrl": "https://k00.fr/u1",
                "hasPassword": true
            }));
        })
        .await;
    let remove_mock = server
        .mock_async(|when, then| {
            when.method(DELETE)
                .path("/api/v2.1/mounts/mount_1/links/download_1/password")
                .header("authorization", "Token token=test-token");
            then.status(200).json_body(json!({
                "id": "download_1",
                "name": "report.pdf",
                "path": "/report.pdf",
                "counter": 1,
                "url": "https://app.koofr.net/links/download_1",
                "shortUrl": "https://k00.fr/r1",
                "hasPassword": false
            }));
        })
        .await;
    let api = authenticated_api(&server).await;
    let mount_id = MountId::parse("mount_1".to_owned()).expect("mount id");

    let reset = api
        .reset_public_link_password(&mount_id, "download_1", PublicLinkKind::Download)
        .await
        .expect("reset password");
    let set = api
        .set_public_link_password(&mount_id, "upload_1", PublicLinkKind::Upload, "Custom12")
        .await
        .expect("set password");
    let removed = api
        .remove_public_link_password(&mount_id, "download_1", PublicLinkKind::Download)
        .await
        .expect("remove password");

    reset_mock.assert_async().await;
    set_mock.assert_async().await;
    remove_mock.assert_async().await;
    assert_eq!(reset.generated_password.as_deref(), Some("gen123"));
    assert!(set.has_password);
    assert!(!removed.has_password);
}

#[tokio::test]
async fn rejects_invalid_public_link_id() {
    let server = MockServer::start_async().await;
    let api = authenticated_api(&server).await;
    let mount_id = MountId::parse("mount_1".to_owned()).expect("mount id");

    let error = api
        .set_public_link_validity(&mount_id, "../bad", PublicLinkKind::Download, None)
        .await
        .expect_err("invalid link id should fail");
    assert!(matches!(error, AppError::InvalidInput("public link id")));
}
