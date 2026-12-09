import { useCallback, useEffect } from 'react'
import { summarizeFloatingTransfers } from '../features/transfers/floatingTransfer'
import { isTauriRuntime, koofr } from '../services/koofr'
import type { SkinId, ThemeId } from '../theme'
import type { AppSettings } from '../types/backend'
import { useLatestRef } from './useLatestRef'
import type { SyncManagerController } from './useSyncManager'
import { isActiveTransfer, type useTransferManager } from './useTransferManager'

type DesktopTransferControls = Pick<ReturnType<typeof useTransferManager>,
  'transfers' | 'getTransfers' | 'floatingCompletionVersion' |
  'pauseTransfer' | 'resumeTransfer' | 'setTransferVisible'> & {
    settings: AppSettings | null
    themeId: ThemeId
    skinId: SkinId
    showNotice: (message: string) => void
    syncControl: Pick<SyncManagerController, 'pairs' | 'completionVersion' | 'setPairPaused'>
  }

export function useDesktopTransferControls({
  transfers, getTransfers, floatingCompletionVersion, settings, themeId, skinId,
  pauseTransfer, resumeTransfer, setTransferVisible, showNotice, syncControl,
}: DesktopTransferControls) {
  const syncControlRef = useLatestRef(syncControl)
  const activeTransferCount = transfers.filter(isActiveTransfer).length

  // Taskbar badge update
  useEffect(() => {
    if (!isTauriRuntime()) return
    void koofr
      .setTaskbarBadge(activeTransferCount, settings?.trayBadge ?? false)
      .catch(() => {})
  }, [activeTransferCount, settings?.trayBadge])

  // Publish floating transfer snapshot
  useEffect(() => {
    if (!isTauriRuntime()) return
    const summary = summarizeFloatingTransfers(transfers, syncControl?.pairs ?? [])
    void koofr
      .publishFloatingTransferSnapshot({
        ...summary,
        completionVersion: floatingCompletionVersion + (syncControl?.completionVersion ?? 0),
        language: settings?.language ?? 'system',
        reduceMotion: settings?.reduceMotion ?? false,
        themeId,
        skinId,
        compactEnabled: settings?.floatingWindowCompactEnabled ?? true,
        clickToggleEnabled: settings?.floatingWindowClickToggleEnabled ?? true,
        doubleClickOpenEnabled:
          settings?.floatingWindowDoubleClickOpenEnabled ?? true,
        resumablePausedCount: transfers.filter(
          (item) => item.state === 'paused' && item.recoveryKind !== null,
        ).length,
      })
      .catch(() => {})
  }, [
    floatingCompletionVersion,
    syncControl?.completionVersion,
    settings?.language,
    settings?.reduceMotion,
    settings?.floatingWindowCompactEnabled,
    settings?.floatingWindowClickToggleEnabled,
    settings?.floatingWindowDoubleClickOpenEnabled,
    themeId,
    skinId,
    transfers,
    syncControl?.pairs,
  ])

  const toggleFloatingTransfers = useCallback(() => {
    const currentTransfers = getTransfers()
    const sync = syncControlRef.current
    const active = currentTransfers.filter(isActiveTransfer)
    const activeSync = (sync?.pairs ?? []).filter((pair) =>
      !pair.paused && (pair.status === 'initializing' || pair.status === 'scanning' || pair.status === 'syncing'),
    )
    if (active.length > 0 || activeSync.length > 0) {
      // Only a transfer with a recovery path can be paused. A folder download
      // has none; pausing it would leave an entry that can be neither resumed
      // nor cleared.
      const pausable = active.filter((item) => item.recoveryKind !== null)
      void Promise.allSettled([
        ...pausable.map((item) => pauseTransfer(item.id)),
        ...(sync ? activeSync.map((pair) => sync.setPairPaused(pair.id, true)) : []),
      ]).then((results) => {
        if (results.some((result) => result.status === 'rejected')) {
          setTransferVisible(true)
          showNotice('部分传输无法暂停，请在传输面板中查看。')
        } else if (pausable.length !== active.length) {
          setTransferVisible(true)
          showNotice(
            pausable.length === 0 && activeSync.length === 0
              ? '文件夹传输可在传输面板中取消。'
              : '其余任务已暂停，文件夹传输仍在继续。',
          )
        }
      })
      return
    }

    const paused = currentTransfers.filter((item) => item.state === 'paused')
    const resumable = paused.filter((item) => item.recoveryKind !== null)
    const pausedSync = sync?.pairs.filter((pair) => pair.paused || pair.status === 'paused') ?? []
    if (resumable.length === 0 && pausedSync.length === 0) {
      if (paused.length > 0) {
        setTransferVisible(true)
        showNotice('这些暂停任务需要在传输面板中处理。')
      }
      return
    }
    for (const item of resumable) void resumeTransfer(item.id, false)
    if (sync) {
      for (const pair of pausedSync) {
        void sync.setPairPaused(pair.id, false).catch(() => showNotice('部分同步无法继续，请在“同步”页面中查看。'))
      }
    }
    if (resumable.length !== paused.length || pausedSync.length > 0) {
      setTransferVisible(true)
      showNotice('已继续可恢复任务；其余任务需要在传输面板中处理。')
    }
  }, [getTransfers, pauseTransfer, resumeTransfer, setTransferVisible, showNotice, syncControlRef])

  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void koofr
      .onFloatingTransferAction((action) => {
        if (!disposed && action === 'toggle') toggleFloatingTransfers()
      })
      .then((stopListening) => {
        if (disposed) stopListening()
        else unlisten = stopListening
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [toggleFloatingTransfers])

}
