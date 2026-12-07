use serde::Deserialize;
use tauri::State;
use zeroize::Zeroizing;

use crate::{
    AppState,
    error::{AppError, CommandError},
    file_ops::{MountId, RemotePath},
    koofr_api::{PublicLink, PublicLinkKind},
};

type CommandResult<T> = Result<T, CommandError>;

const MILLIS_PER_DAY: u64 = 86_400_000;
const MAX_CUSTOM_EXPIRE_DAYS: u64 = 3_650;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePublicLinkOptions {
    kind: PublicLinkKind,
    expire_days: u32,
    require_password: bool,
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum PublicLinkValidityUpdate {
    Never,
    ExpireDays {
        days: u32,
    },
    #[serde(rename_all = "camelCase")]
    ExpireAt {
        valid_to: u64,
    },
}

#[derive(Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum PublicLinkPasswordUpdate {
    Reset,
    Remove,
    Set { password: String },
}

fn current_unix_ms() -> Result<u64, AppError> {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| AppError::LocalData)?
        .as_millis();
    u64::try_from(millis).map_err(|_| AppError::LocalData)
}

fn resolve_valid_to(
    update: PublicLinkValidityUpdate,
    now_ms: u64,
) -> Result<Option<u64>, AppError> {
    match update {
        PublicLinkValidityUpdate::Never => Ok(None),
        PublicLinkValidityUpdate::ExpireDays { days } => {
            if !(1..=365).contains(&days) {
                return Err(AppError::InvalidInput("link expiration"));
            }
            now_ms
                .checked_add(u64::from(days) * MILLIS_PER_DAY)
                .map(Some)
                .ok_or(AppError::InvalidInput("link expiration"))
        }
        PublicLinkValidityUpdate::ExpireAt { valid_to } => {
            let max_valid_to = now_ms.saturating_add(MAX_CUSTOM_EXPIRE_DAYS * MILLIS_PER_DAY);
            if valid_to <= now_ms || valid_to > max_valid_to {
                return Err(AppError::InvalidInput("link expiration"));
            }
            Ok(Some(valid_to))
        }
    }
}

fn validate_link_password(password: &str) -> Result<(), AppError> {
    let valid = (6..=16).contains(&password.len())
        && password.bytes().all(|byte| byte.is_ascii_alphanumeric());
    if !valid {
        return Err(AppError::InvalidInput("link password"));
    }
    Ok(())
}

#[tauri::command]
pub async fn list_public_links(
    state: State<'_, AppState>,
    mount_id: String,
) -> CommandResult<Vec<PublicLink>> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    state
        .api
        .list_public_links(&mount_id)
        .await
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn create_public_link(
    state: State<'_, AppState>,
    mount_id: String,
    path: String,
    options: CreatePublicLinkOptions,
) -> CommandResult<PublicLink> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    let path = RemotePath::parse(path).map_err(CommandError::from)?;
    if options.expire_days > 365 {
        return Err(crate::error::AppError::InvalidInput("link expiration").into());
    }
    let info = state
        .api
        .file_info(&mount_id, &path)
        .await
        .map_err(CommandError::from)?;
    let kind = if info.entry_type == "file" {
        PublicLinkKind::Download
    } else {
        options.kind
    };
    let mut link = state
        .api
        .create_public_link(&mount_id, &path, kind)
        .await
        .map_err(CommandError::from)?;
    let configure = async {
        if options.expire_days > 0 {
            let valid_to = current_unix_ms().and_then(|now_ms| {
                now_ms
                    .checked_add(u64::from(options.expire_days) * MILLIS_PER_DAY)
                    .ok_or(crate::error::AppError::LocalData)
            })?;
            link = state
                .api
                .set_public_link_validity(&mount_id, &link.id, kind, Some(valid_to))
                .await?;
        }
        if options.require_password {
            link = state
                .api
                .reset_public_link_password(&mount_id, &link.id, kind)
                .await?;
        }
        Ok::<(), crate::error::AppError>(())
    }
    .await;
    if let Err(error) = configure {
        let _ = state
            .api
            .delete_public_link(&mount_id, &link.id, kind)
            .await;
        return Err(CommandError::from(error));
    }
    Ok(link)
}

#[tauri::command]
pub async fn delete_public_link(
    state: State<'_, AppState>,
    mount_id: String,
    link_id: String,
    kind: PublicLinkKind,
) -> CommandResult<()> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    state
        .api
        .delete_public_link(&mount_id, &link_id, kind)
        .await
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn update_public_link_validity(
    state: State<'_, AppState>,
    mount_id: String,
    link_id: String,
    kind: PublicLinkKind,
    validity: PublicLinkValidityUpdate,
) -> CommandResult<PublicLink> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    let now_ms = current_unix_ms().map_err(CommandError::from)?;
    let valid_to = resolve_valid_to(validity, now_ms).map_err(CommandError::from)?;
    state
        .api
        .set_public_link_validity(&mount_id, &link_id, kind, valid_to)
        .await
        .map_err(CommandError::from)
}

#[tauri::command]
pub async fn update_public_link_password(
    state: State<'_, AppState>,
    mount_id: String,
    link_id: String,
    kind: PublicLinkKind,
    password: PublicLinkPasswordUpdate,
) -> CommandResult<PublicLink> {
    let mount_id = MountId::parse(mount_id).map_err(CommandError::from)?;
    match password {
        PublicLinkPasswordUpdate::Reset => state
            .api
            .reset_public_link_password(&mount_id, &link_id, kind)
            .await
            .map_err(CommandError::from),
        PublicLinkPasswordUpdate::Remove => state
            .api
            .remove_public_link_password(&mount_id, &link_id, kind)
            .await
            .map_err(CommandError::from),
        PublicLinkPasswordUpdate::Set { password } => {
            let password = Zeroizing::new(password);
            validate_link_password(password.as_str()).map_err(CommandError::from)?;
            state
                .api
                .set_public_link_password(&mount_id, &link_id, kind, password.as_str())
                .await
                .map_err(CommandError::from)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        MAX_CUSTOM_EXPIRE_DAYS, MILLIS_PER_DAY, PublicLinkPasswordUpdate, PublicLinkValidityUpdate,
        resolve_valid_to, validate_link_password,
    };
    use crate::error::AppError;

    #[test]
    fn deserializes_validity_and_password_update_payloads() {
        let never: PublicLinkValidityUpdate =
            serde_json::from_str(r#"{"mode":"never"}"#).expect("parse never");
        assert!(matches!(never, PublicLinkValidityUpdate::Never));

        let days: PublicLinkValidityUpdate =
            serde_json::from_str(r#"{"mode":"expireDays","days":7}"#).expect("parse expireDays");
        assert!(matches!(
            days,
            PublicLinkValidityUpdate::ExpireDays { days: 7 }
        ));

        let at: PublicLinkValidityUpdate =
            serde_json::from_str(r#"{"mode":"expireAt","validTo":1800000000000}"#)
                .expect("parse expireAt");
        assert!(matches!(
            at,
            PublicLinkValidityUpdate::ExpireAt {
                valid_to: 1_800_000_000_000
            }
        ));

        let reset: PublicLinkPasswordUpdate =
            serde_json::from_str(r#"{"mode":"reset"}"#).expect("parse reset");
        assert!(matches!(reset, PublicLinkPasswordUpdate::Reset));

        let remove: PublicLinkPasswordUpdate =
            serde_json::from_str(r#"{"mode":"remove"}"#).expect("parse remove");
        assert!(matches!(remove, PublicLinkPasswordUpdate::Remove));

        let set: PublicLinkPasswordUpdate =
            serde_json::from_str(r#"{"mode":"set","password":"Abc123"}"#).expect("parse set");
        assert!(matches!(
            set,
            PublicLinkPasswordUpdate::Set { ref password } if password == "Abc123"
        ));
    }

    #[test]
    fn validates_validity_bounds() {
        let now = 1_700_000_000_000_u64;
        assert_eq!(
            resolve_valid_to(PublicLinkValidityUpdate::Never, now).expect("never"),
            None
        );
        assert_eq!(
            resolve_valid_to(PublicLinkValidityUpdate::ExpireDays { days: 7 }, now)
                .expect("7 days"),
            Some(now + 7 * MILLIS_PER_DAY)
        );
        assert!(matches!(
            resolve_valid_to(PublicLinkValidityUpdate::ExpireDays { days: 0 }, now),
            Err(AppError::InvalidInput("link expiration"))
        ));
        assert!(matches!(
            resolve_valid_to(PublicLinkValidityUpdate::ExpireDays { days: 366 }, now),
            Err(AppError::InvalidInput("link expiration"))
        ));
        assert!(matches!(
            resolve_valid_to(PublicLinkValidityUpdate::ExpireAt { valid_to: now }, now),
            Err(AppError::InvalidInput("link expiration"))
        ));
        assert!(matches!(
            resolve_valid_to(
                PublicLinkValidityUpdate::ExpireAt {
                    valid_to: now + (MAX_CUSTOM_EXPIRE_DAYS + 1) * MILLIS_PER_DAY
                },
                now
            ),
            Err(AppError::InvalidInput("link expiration"))
        ));
        assert_eq!(
            resolve_valid_to(
                PublicLinkValidityUpdate::ExpireAt {
                    valid_to: now + MILLIS_PER_DAY
                },
                now
            )
            .expect("valid custom"),
            Some(now + MILLIS_PER_DAY)
        );
    }

    #[test]
    fn validates_custom_link_password_bounds() {
        assert!(validate_link_password("Abc123").is_ok());
        assert!(validate_link_password("A1b2C3d4E5f6G7h8").is_ok());
        assert!(matches!(
            validate_link_password("short"),
            Err(AppError::InvalidInput("link password"))
        ));
        assert!(matches!(
            validate_link_password("TooLongPassword17"),
            Err(AppError::InvalidInput("link password"))
        ));
        assert!(matches!(
            validate_link_password("Abc12!"),
            Err(AppError::InvalidInput("link password"))
        ));
    }
}
