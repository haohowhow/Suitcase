use serde::Serialize;
use tauri::{AppHandle, State};
use zeroize::Zeroizing;

use super::{CommandResult, TRANSFER_STOP_GRACE};
use crate::{AppState, error::CommandError, koofr_api::SessionInfo};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginBootstrap {
    session: SessionInfo,
    saved_email: Option<String>,
}

#[tauri::command]
pub async fn connect_koofr(
    app: AppHandle,
    state: State<'_, AppState>,
    email: String,
    app_password: String,
    remember_password: bool,
) -> CommandResult<SessionInfo> {
    let _file_tools = state.file_tools.account_change().await;
    state.split_package_probes.cancel(None);
    // Switching accounts pauses rather than cancels: the previous account's
    // resumable transfers keep their checkpoints and show up again on its next login.
    state.transfers.pause_all();
    state.sync.stop_all();
    state.transfers.wait_until_idle(TRANSFER_STOP_GRACE).await;
    state.local_access.clear();
    state.vault.reset().await;
    if let Some(sessions) = crate::stream_session::STREAM_SESSIONS.get() {
        sessions.close_all();
    }
    let app_password = Zeroizing::new(app_password);
    let session = state
        .api
        .authenticate(&email, app_password.as_str())
        .await
        .map_err(CommandError::from)?;
    let owner_id = state
        .api
        .recovery_scope()
        .await
        .map_err(CommandError::from)?;
    state
        .sync
        .start_for_owner(app, owner_id)
        .map_err(CommandError::from)?;
    let previous_email = state.settings.remembered_email().await;
    if remember_password {
        if let Some(previous) = previous_email.filter(|previous| previous != &email) {
            state
                .credentials
                .delete(previous)
                .await
                .map_err(CommandError::from)?;
        }
        state
            .credentials
            .save(email.clone(), app_password)
            .await
            .map_err(CommandError::from)?;
        state
            .settings
            .set_remembered_email(Some(email.clone()))
            .await
            .map_err(CommandError::from)?;
    } else if let Some(previous) = previous_email {
        state
            .credentials
            .delete(previous)
            .await
            .map_err(CommandError::from)?;
        state
            .settings
            .set_remembered_email(None)
            .await
            .map_err(CommandError::from)?;
    }
    let (mode, _) = state.settings.cache_policy().await;
    let _ = state
        .cache
        .select_account(
            session
                .user_id
                .clone()
                .unwrap_or_else(|| email.to_ascii_lowercase()),
            mode,
        )
        .await;
    Ok(session)
}

#[tauri::command]
pub async fn restore_saved_login(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<LoginBootstrap> {
    let session = state.api.session_info().await;
    if session.authenticated {
        return Ok(LoginBootstrap {
            session,
            saved_email: state.settings.remembered_email().await,
        });
    }
    let _file_tools = state.file_tools.account_change().await;
    // Another restore or a manual login may have completed while this call waited.
    let session = state.api.session_info().await;
    if session.authenticated {
        return Ok(LoginBootstrap {
            session,
            saved_email: state.settings.remembered_email().await,
        });
    }
    let Some(email) = state.settings.remembered_email().await else {
        return Ok(LoginBootstrap {
            session: state.api.session_info().await,
            saved_email: None,
        });
    };
    let Some(password) = state
        .logger
        .trace(
            "auth",
            "load_saved_credential",
            None,
            state.credentials.load(email.clone()),
        )
        .await
        .map_err(CommandError::from)?
    else {
        state
            .settings
            .set_remembered_email(None)
            .await
            .map_err(CommandError::from)?;
        return Ok(LoginBootstrap {
            session: state.api.session_info().await,
            saved_email: None,
        });
    };
    let session = state
        .api
        .authenticate(&email, password.as_str())
        .await
        .map_err(CommandError::from)?;
    let owner_id = state
        .api
        .recovery_scope()
        .await
        .map_err(CommandError::from)?;
    state
        .sync
        .start_for_owner(app, owner_id)
        .map_err(CommandError::from)?;
    state.vault.reset().await;
    if let Some(sessions) = crate::stream_session::STREAM_SESSIONS.get() {
        sessions.close_all();
    }
    let (mode, _) = state.settings.cache_policy().await;
    let _ = state
        .cache
        .select_account(
            session
                .user_id
                .clone()
                .unwrap_or_else(|| email.to_ascii_lowercase()),
            mode,
        )
        .await;
    Ok(LoginBootstrap {
        session,
        saved_email: Some(email),
    })
}

#[tauri::command]
pub async fn disconnect_koofr(state: State<'_, AppState>) -> CommandResult<()> {
    let _file_tools = state.file_tools.account_change().await;
    state.split_package_probes.cancel(None);
    // Signing out (also the idle timeout) pauses transfers so they can be resumed
    // after the next sign-in, and lets them save their state before the session ends.
    state.transfers.pause_all();
    state.sync.stop_all();
    state.transfers.wait_until_idle(TRANSFER_STOP_GRACE).await;
    state.vault.reset().await;
    state.api.disconnect().await;
    state.local_access.clear();
    if let Some(sessions) = crate::stream_session::STREAM_SESSIONS.get() {
        sessions.close_all();
    }
    Ok(())
}
