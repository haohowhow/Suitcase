use std::{collections::HashMap, sync::Mutex, time::Duration};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::error::AppError;

const FOLDER_SPLIT_OFFER_TIMEOUT: Duration = Duration::from_secs(5 * 60);

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FolderSplitChoice {
    Restore,
    Keep,
    Cancel,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSplitOffer {
    request_id: Uuid,
    package_count: usize,
}

#[derive(Default)]
pub struct FolderSplitChoices(Mutex<HashMap<Uuid, oneshot::Sender<FolderSplitChoice>>>);

impl FolderSplitChoices {
    fn take(&self, id: Uuid) -> Option<oneshot::Sender<FolderSplitChoice>> {
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&id)
    }

    pub fn reply(&self, id: Uuid, choice: FolderSplitChoice) -> bool {
        self.take(id)
            .is_some_and(|sender| sender.send(choice).is_ok())
    }

    pub(super) async fn ask(
        &self,
        channel: &Channel<FolderSplitOffer>,
        package_count: usize,
        cancel: &CancellationToken,
    ) -> Result<bool, AppError> {
        let id = Uuid::new_v4();
        let (sender, reply) = oneshot::channel();
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(id, sender);
        let _pending = PendingOffer { choices: self, id };
        channel
            .send(FolderSplitOffer {
                request_id: id,
                package_count,
            })
            .map_err(|_| AppError::Cancelled)?;
        match tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(AppError::Cancelled),
            choice = reply => choice.map_err(|_| AppError::Cancelled)?,
            () = tokio::time::sleep(FOLDER_SPLIT_OFFER_TIMEOUT) => return Err(AppError::FolderSplitChoiceTimeout),
        } {
            FolderSplitChoice::Restore => Ok(true),
            FolderSplitChoice::Keep => Ok(false),
            FolderSplitChoice::Cancel => Err(AppError::Cancelled),
        }
    }
}

struct PendingOffer<'a> {
    choices: &'a FolderSplitChoices,
    id: Uuid,
}

impl Drop for PendingOffer<'_> {
    fn drop(&mut self) {
        self.choices.take(self.id);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[tokio::test(start_paused = true)]
    async fn unanswered_offer_expires_and_releases_its_pending_reply() {
        let choices = FolderSplitChoices::default();
        let sent = Arc::new(Mutex::new(None));
        let sent_id = sent.clone();
        let channel = Channel::new(move |body| {
            let offer = body.deserialize::<serde_json::Value>().unwrap();
            *sent_id.lock().unwrap() = Some(offer["requestId"].as_str().unwrap().parse().unwrap());
            Ok(())
        });
        assert!(matches!(
            choices.ask(&channel, 1, &CancellationToken::new()).await,
            Err(AppError::FolderSplitChoiceTimeout)
        ));
        let expired = sent.lock().unwrap().unwrap();
        assert!(!choices.reply(expired, FolderSplitChoice::Restore));
        assert!(choices.0.lock().unwrap().is_empty());
    }
}
