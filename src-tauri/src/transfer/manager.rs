use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
};

use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::error::AppError;

use super::{BandwidthLimiter, TransferDirection};
use crate::settings::BandwidthMode;

const MAX_CONCURRENCY: usize = 16;

pub struct TransferManager {
    active: Mutex<HashMap<String, TransferControl>>,
    closing: AtomicBool,
    upload_gate: Arc<DynamicGate>,
    download_gate: Arc<DynamicGate>,
    bandwidth: BandwidthLimiter,
}

impl Default for TransferManager {
    fn default() -> Self {
        Self {
            active: Mutex::new(HashMap::new()),
            closing: AtomicBool::new(false),
            upload_gate: Arc::new(DynamicGate::new(2)),
            download_gate: Arc::new(DynamicGate::new(3)),
            bandwidth: BandwidthLimiter::default(),
        }
    }
}

struct TransferControl {
    token: CancellationToken,
    pause_requested: Arc<AtomicBool>,
}

#[derive(Default)]
struct GateState {
    active: usize,
    limit: usize,
}

struct DynamicGate {
    state: Mutex<GateState>,
    changed: Notify,
}

impl DynamicGate {
    fn new(limit: usize) -> Self {
        Self {
            state: Mutex::new(GateState { active: 0, limit }),
            changed: Notify::new(),
        }
    }

    async fn acquire(
        self: &Arc<Self>,
        cancel: &CancellationToken,
    ) -> Result<DynamicPermit, AppError> {
        loop {
            let notified = self.changed.notified();
            {
                let mut state = lock(&self.state);
                if state.active < state.limit {
                    state.active += 1;
                    return Ok(DynamicPermit { gate: self.clone() });
                }
            }
            tokio::select! {
                () = notified => {}
                () = cancel.cancelled() => return Err(AppError::Cancelled),
            }
        }
    }

    fn set_limit(&self, limit: usize) {
        lock(&self.state).limit = limit.clamp(1, MAX_CONCURRENCY);
        self.changed.notify_waiters();
    }
}

pub struct DynamicPermit {
    gate: Arc<DynamicGate>,
}

impl Drop for DynamicPermit {
    fn drop(&mut self) {
        let mut state = lock(&self.gate.state);
        state.active = state.active.saturating_sub(1);
        drop(state);
        self.gate.changed.notify_waiters();
    }
}

/// An active transfer ID. Dropping it releases the ID, so an early `?` return can
/// no longer leave a transfer that can never be registered, paused or resumed again.
pub struct TransferRegistration<'a> {
    manager: &'a TransferManager,
    transfer_id: String,
    token: CancellationToken,
}

impl TransferRegistration<'_> {
    pub fn token(&self) -> &CancellationToken {
        &self.token
    }

    /// Releases the ID and reports whether the user asked to pause it. Call it
    /// before the terminal event goes out: the UI may resume the same ID at once.
    pub fn finish(self) -> bool {
        self.manager.was_paused(&self.transfer_id)
    }
}

impl Drop for TransferRegistration<'_> {
    fn drop(&mut self) {
        self.manager.finish(&self.transfer_id);
    }
}

impl TransferManager {
    pub fn register_scoped(&self, transfer_id: &str) -> Result<TransferRegistration<'_>, AppError> {
        let token = self.register(transfer_id)?;
        Ok(TransferRegistration {
            manager: self,
            transfer_id: transfer_id.to_owned(),
            token,
        })
    }

    pub fn register(&self, transfer_id: &str) -> Result<CancellationToken, AppError> {
        validate_transfer_id(transfer_id)?;
        let mut active = self.active();
        if self.closing.load(Ordering::Acquire) {
            return Err(AppError::Cancelled);
        }
        if active.contains_key(transfer_id) {
            return Err(AppError::DuplicateTransfer);
        }
        let token = CancellationToken::new();
        active.insert(
            transfer_id.to_owned(),
            TransferControl {
                token: token.clone(),
                pause_requested: Arc::new(AtomicBool::new(false)),
            },
        );
        Ok(token)
    }

    pub async fn acquire(
        &self,
        direction: TransferDirection,
        cancel: &CancellationToken,
    ) -> Result<DynamicPermit, AppError> {
        match direction {
            TransferDirection::Upload => self.upload_gate.acquire(cancel).await,
            TransferDirection::Download => self.download_gate.acquire(cancel).await,
        }
    }

    pub fn finish(&self, transfer_id: &str) {
        self.active().remove(transfer_id);
        self.bandwidth.finish(transfer_id);
    }

    pub fn active_count(&self) -> usize {
        self.active().len()
    }

    pub fn is_active(&self, transfer_id: &str) -> bool {
        self.active().contains_key(transfer_id)
    }

    pub fn cancel(&self, transfer_id: &str) -> Result<bool, AppError> {
        validate_transfer_id(transfer_id)?;
        let active = self.active();
        let control = active.get(transfer_id);
        if let Some(control) = control {
            control.pause_requested.store(false, Ordering::Release);
            control.token.cancel();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn pause(&self, transfer_id: &str) -> Result<bool, AppError> {
        validate_transfer_id(transfer_id)?;
        let active = self.active();
        let control = active.get(transfer_id);
        if let Some(control) = control {
            control.pause_requested.store(true, Ordering::Release);
            control.token.cancel();
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn was_paused(&self, transfer_id: &str) -> bool {
        self.active()
            .get(transfer_id)
            .is_some_and(|control| control.pause_requested.load(Ordering::Acquire))
    }

    /// Stops every running or queued transfer the way the pause button does, so
    /// resumable ones keep their partial data and checkpoint. Used when the app
    /// quits or the account signs out.
    pub fn pause_all(&self) {
        for control in self.active().values() {
            control.pause_requested.store(true, Ordering::Release);
            control.token.cancel();
        }
    }

    pub fn close(&self) {
        self.closing.store(true, Ordering::Release);
        self.pause_all();
    }

    /// Waits until every transfer has released its ID, or `limit` has passed.
    /// Returns whether all of them stopped in time.
    pub async fn wait_until_idle(&self, limit: std::time::Duration) -> bool {
        let deadline = tokio::time::Instant::now() + limit;
        loop {
            if self.active_count() == 0 {
                return true;
            }
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }

    pub fn set_concurrency(&self, upload: usize, download: usize) {
        self.upload_gate.set_limit(upload);
        self.download_gate.set_limit(download);
    }

    pub fn set_bandwidth(&self, mode: BandwidthMode, global_kib: u32, per_task_kib: u32) {
        self.bandwidth.configure(mode, global_kib, per_task_kib);
    }

    pub async fn throttle(
        &self,
        transfer_id: &str,
        byte_count: usize,
        cancel: &CancellationToken,
    ) -> Result<(), AppError> {
        self.bandwidth
            .acquire(transfer_id, byte_count, cancel)
            .await
    }

    fn active(&self) -> MutexGuard<'_, HashMap<String, TransferControl>> {
        lock(&self.active)
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    match mutex.lock() {
        Ok(value) => value,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn validate_transfer_id(transfer_id: &str) -> Result<(), AppError> {
    let parsed =
        uuid::Uuid::parse_str(transfer_id).map_err(|_| AppError::InvalidInput("transfer id"))?;
    if parsed.is_nil() {
        return Err(AppError::InvalidInput("transfer id"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::TransferManager;
    use crate::transfer::TransferDirection;

    #[test]
    fn closing_stops_active_work_and_refuses_new_transfers() {
        let manager = TransferManager::default();
        let id = uuid::Uuid::new_v4().to_string();
        let token = manager.register(&id).expect("register active transfer");
        manager.close();
        assert!(token.is_cancelled());
        assert!(manager.was_paused(&id));
        assert!(matches!(
            manager.register(&uuid::Uuid::new_v4().to_string()),
            Err(crate::error::AppError::Cancelled)
        ));
    }

    #[test]
    fn transfer_ids_are_unique_and_cancellable() {
        let manager = TransferManager::default();
        let id = uuid::Uuid::new_v4().to_string();
        let token = manager.register(&id).expect("register transfer");
        assert!(manager.register(&id).is_err());
        assert!(manager.cancel(&id).expect("cancel transfer"));
        assert!(token.is_cancelled());
        assert!(!manager.was_paused(&id));
        manager.finish(&id);
        assert!(!manager.cancel(&id).expect("cancel missing transfer"));
    }

    #[test]
    fn dropped_registration_releases_the_transfer_id() {
        let manager = TransferManager::default();
        let id = uuid::Uuid::new_v4().to_string();
        let early_return = || -> Result<(), crate::error::AppError> {
            let _registration = manager.register_scoped(&id)?;
            Err(crate::error::AppError::LocalData)
        };
        assert!(early_return().is_err());
        assert_eq!(manager.active_count(), 0);

        let registration = manager.register_scoped(&id).expect("register again");
        assert!(manager.pause(&id).expect("pause transfer"));
        assert!(registration.token().is_cancelled());
        assert!(registration.finish());
        assert!(manager.register_scoped(&id).is_ok());
    }

    #[tokio::test]
    async fn pause_all_marks_every_transfer_paused_and_waits_for_them() {
        let manager = std::sync::Arc::new(TransferManager::default());
        let first = uuid::Uuid::new_v4().to_string();
        let second = uuid::Uuid::new_v4().to_string();
        let first_token = manager.register(&first).expect("register first");
        let second_token = manager.register(&second).expect("register second");

        manager.pause_all();

        assert!(first_token.is_cancelled() && second_token.is_cancelled());
        assert!(manager.was_paused(&first) && manager.was_paused(&second));
        assert!(
            !manager
                .wait_until_idle(std::time::Duration::from_millis(60))
                .await
        );
        let finishing = manager.clone();
        let (first_id, second_id) = (first.clone(), second.clone());
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            finishing.finish(&first_id);
            finishing.finish(&second_id);
        });
        assert!(
            manager
                .wait_until_idle(std::time::Duration::from_secs(2))
                .await
        );
    }

    #[tokio::test]
    async fn lowering_limit_does_not_interrupt_running_work() {
        let manager = TransferManager::default();
        let first_cancel = tokio_util::sync::CancellationToken::new();
        let second_cancel = tokio_util::sync::CancellationToken::new();
        let first = manager
            .acquire(TransferDirection::Upload, &first_cancel)
            .await
            .expect("first permit");
        let second = manager
            .acquire(TransferDirection::Upload, &second_cancel)
            .await
            .expect("second permit");
        manager.set_concurrency(1, 3);
        drop(first);

        let third_cancel = tokio_util::sync::CancellationToken::new();
        let pending = manager.acquire(TransferDirection::Upload, &third_cancel);
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(25), pending)
                .await
                .is_err()
        );
        drop(second);
        manager
            .acquire(TransferDirection::Upload, &third_cancel)
            .await
            .expect("permit after active work drains");
    }

    #[tokio::test]
    async fn queued_work_can_be_cancelled() {
        let manager = TransferManager::default();
        manager.set_concurrency(1, 1);
        let running_cancel = tokio_util::sync::CancellationToken::new();
        let _running = manager
            .acquire(TransferDirection::Download, &running_cancel)
            .await
            .expect("running permit");
        let queued_cancel = tokio_util::sync::CancellationToken::new();
        queued_cancel.cancel();
        assert!(
            manager
                .acquire(TransferDirection::Download, &queued_cancel)
                .await
                .is_err()
        );
    }
}
