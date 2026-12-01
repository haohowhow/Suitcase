import { useCallback, useEffect, useRef, useState } from 'react'
import { beginDownload } from '../features/transfers/beginDownload'
import {
  shouldPromptForFloatingWindow,
  summarizeFloatingTransfers,
} from '../features/transfers/floatingTransfer'
import {
  mergeTransferProgress,
} from '../features/transfers/transferProgress'
import {
  commandErrorMessage,
  isCommandErrorCode,
  isTauriRuntime,
  koofr,
  showTransferNotification,
} from '../services/koofr'
import type { ThemeId } from '../theme'
import type {
  AppSettings,
  DownloadHistoryItem,
  FolderSplitChoice,
  FolderSplitOffer,
  LocalFileSelection,
  ResumableTransfer,
  TransferProgress,
  TransferResult,
  SyncPairSummary,
} from '../types/backend'
import type { DownloadTarget, SplitUploadSettings, TransferItem } from '../types/files'
import type { VaultTransferSpec } from '../types/vault'
import { isDirectory } from '../utils/format'
import { useLatestRef } from './useLatestRef'

type TransferUpdate =
  | TransferItem[]
  | ((current: TransferItem[]) => TransferItem[])

interface BatchTask {
  item: TransferItem
  run: (releaseAdmission: () => void) => Promise<unknown>
  discard?: () => void
  paused?: boolean
}

interface PendingFolderSplitOffer extends FolderSplitOffer {
  readonly transferId: string
  readonly folderName: string
}

function splitDownloadCannotResume(error: unknown) {
  return isCommandErrorCode(error, 'split_package_changed')
    || isCommandErrorCode(error, 'split_file_integrity_error')
}

function isActiveTransfer(item: TransferItem) {
  return (
    item.state === 'queued' ||
    item.state === 'running' ||
    item.state === 'retrying'
  )
}

export function useTransferManager(
  authState: string,
  settings: AppSettings | null,
  themeId: ThemeId,
  refreshCurrentDirectory: () => Promise<void>,
  refreshDirectoryIfCurrent: (mountId: string, path: string) => Promise<void>,
  showNotice: (message: string) => void,
  openDownloadDestination: (
    files: DownloadTarget[],
    mountId: string,
    fallbackDirectory: string,
    errorMessage?: string,
  ) => void,
  syncControl?: {
    readonly pairs: readonly SyncPairSummary[]
    readonly completionVersion?: number
    readonly setPairPaused: (pairId: string, paused: boolean) => Promise<void>
  },
) {
  const [transfers, setTransfersState] = useState<TransferItem[]>([])
  // The ref is the source of truth and the state mirrors it. Event handlers can
  // read the latest list synchronously, and every update runs exactly once
  // instead of inside a React state updater that StrictMode invokes twice.
  const transfersRef = useRef<TransferItem[]>([])
  const setTransfers = useCallback((update: TransferUpdate) => {
    const next =
      typeof update === 'function' ? update(transfersRef.current) : update
    if (next === transfersRef.current) return
    transfersRef.current = next
    setTransfersState(next)
  }, [])
  const [transferVisible, setTransferVisible] = useState(false)
  const [floatingCompletionVersion, setFloatingCompletionVersion] = useState(0)
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [downloadError, setDownloadError] = useState('')
  const [folderSplitOffers, setFolderSplitOffers] = useState<PendingFolderSplitOffer[]>([])
  const [replyingToFolderSplit, setReplyingToFolderSplit] = useState(false)
  const settingsRef = useLatestRef(settings)
  const syncControlRef = useLatestRef(syncControl)
  const pendingBatch = useRef(new Map<string, BatchTask>())
  const activeBatch = useRef(0)
  const accountGeneration = useRef(0)
  const admissionOnHold = useRef(false)
  // Transfers whose completion has already been announced. A completion can be
  // observed twice, through the progress event and through the command result.
  const announcedCompletionsRef = useRef(new Set<string>())

  const activeTransferCount = transfers.filter(isActiveTransfer).length

  const pumpBatch = useCallback(function pump() {
    if (admissionOnHold.current) return
    // Rust still controls the network slots. Admit only a small number of
    // prequeued tasks at a time so large selections don't fill its checkpoint store.
    for (const [id, task] of pendingBatch.current) {
      if (activeBatch.current >= 32) break
      if (task.paused) continue
      pendingBatch.current.delete(id)
      activeBatch.current += 1
      let admitted = true
      const releaseAdmission = () => {
        if (!admitted) return
        admitted = false
        activeBatch.current -= 1
        queueMicrotask(pump)
      }
      void task.run(releaseAdmission).catch((error) => {
        setTransfers((current) => current.map((item) => item.id === id
          ? { ...item, state: 'failed', recoveryKind: null }
          : item))
        showNotice(commandErrorMessage(error, '无法准备这个传输任务。'))
      }).finally(releaseAdmission)
    }
  }, [setTransfers, showNotice])

  const holdBatchAdmission = useCallback((hold: boolean) => {
    admissionOnHold.current = hold
    if (hold) accountGeneration.current += 1
    else pumpBatch()
  }, [pumpBatch])

  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void koofr.onTransfersClosing(() => {
      if (!disposed) holdBatchAdmission(true)
    }).then((stop) => {
      if (disposed) stop()
      else unlisten = stop
    }).catch(() => {})
    return () => { disposed = true; unlisten?.() }
  }, [holdBatchAdmission])

  const enqueueBatch = useCallback((tasks: BatchTask[]) => {
    for (const task of tasks) pendingBatch.current.set(task.item.id, task)
    setTransfers((current) => [...tasks.map((task) => task.item), ...current])
    setTransferVisible(true)
    pumpBatch()
  }, [pumpBatch, setTransfers])

  // Taskbar badge update
  useEffect(() => {
    if (!isTauriRuntime()) return
    void koofr
      .setTaskbarBadge(activeTransferCount, settings?.trayBadge ?? false)
      .catch(() => {})
  }, [activeTransferCount, settings?.trayBadge])

  const announceCompletion = useCallback(
    (transferId: string) => {
      if (announcedCompletionsRef.current.has(transferId)) return
      const item = transfersRef.current.find(
        (candidate) => candidate.id === transferId,
      )
      if (!item) return
      announcedCompletionsRef.current.add(transferId)
      setFloatingCompletionVersion((current) => current + 1)
      const currentSettings = settingsRef.current
      if (currentSettings?.notifyOnComplete) {
        showTransferNotification(item.name, currentSettings.notifySound ?? false)
      }
      if (
        currentSettings?.openFolderAfterDownload &&
        item.direction === 'download'
      ) {
        void koofr.openDownloadedFolder(transferId).catch((error) => {
          showNotice(
            commandErrorMessage(error, '下载已完成，但无法打开所在文件夹。'),
          )
        })
      }
    },
    [settingsRef, showNotice],
  )

  // Transfer progress event listener
  useEffect(() => {
    if (authState !== 'signedIn') return
    let disposed = false
    let unlisten: (() => void) | undefined

    void koofr
      .onTransferProgress((progress: TransferProgress) => {
        if (disposed) return
        // Sync and on-demand hydration report progress for transfers that are
        // not listed here; there is nothing to merge for them.
        const known = transfersRef.current.some(
          (item) => item.id === progress.transferId,
        )
        if (!known) return
        setTransfers((current) => mergeTransferProgress(current, progress))
        if (progress.state === 'completed') {
          announceCompletion(progress.transferId)
        }
      })
      .then((stopListening) => {
        if (disposed) stopListening()
        else unlisten = stopListening
      })

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [announceCompletion, authState, setTransfers])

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
    transfers,
    syncControl?.pairs,
  ])

  // Restore history and checkpoints on sign in
  useEffect(() => {
    let active = true
    if (authState !== 'signedIn') {
      holdBatchAdmission(true)
      pendingBatch.current.clear()
      announcedCompletionsRef.current.clear()
      setFolderSplitOffers((current) => current.length ? [] : current)
      setReplyingToFolderSplit(false)
      setTransfers((current) => (current.length === 0 ? current : []))
      return () => {
        active = false
      }
    }

    holdBatchAdmission(false)
    void Promise.all([
      koofr.listDownloadHistory(),
      koofr.listResumableTransfers().catch(() => []),
    ])
      .then(([history, checkpoints]: [DownloadHistoryItem[], ResumableTransfer[]]) => {
        if (!active) return
        setTransfers((current) => {
          const cachedById = new Map(current.map((item) => [item.id, item]))
          const historyById = new Map(history.map((item) => [item.transferId, item]))
          const cachedCheckpoints = new Map(
            checkpoints.map((item) => [item.transferId, item]),
          )
          const restored: TransferItem[] = history
            .filter((item) => !cachedById.has(item.transferId))
            .map((item) => ({
              id: item.transferId,
              name: item.name,
              direction: 'download' as const,
              state: item.state,
              bytesTransferred: item.bytesTransferred,
              totalBytes: item.totalBytes,
              localKind: item.localKind,
              recoveryKind:
                item.recoveryKind ??
                cachedCheckpoints.get(item.transferId)?.recoveryKind ??
                null,
              sourceMountId: item.mountId,
              sourceVault: item.remotePath.startsWith('vault:'),
              remotePath: item.remotePath.startsWith('vault:') ? null : item.remotePath,
              localPath: item.localPath,
              startedAt:
                cachedById.get(item.transferId)?.startedAt ?? item.startedAt,
              finishedAt:
                cachedById.get(item.transferId)?.finishedAt ?? item.finishedAt,
              speedSamples:
                cachedById.get(item.transferId)?.speedSamples ??
                item.speedSamples,
              splitProgress:
                cachedCheckpoints.get(item.transferId)?.splitProgress ??
                undefined,
              integrityStatus: item.integrityStatus,
            }))
          const resumable: TransferItem[] = checkpoints.map((item) => {
            const cached = cachedById.get(item.transferId)
            const saved = historyById.get(item.transferId)
            return {
              id: item.transferId,
              name: item.name,
              direction: item.direction,
              state: 'paused' as const,
              bytesTransferred: item.bytesTransferred,
              totalBytes: item.totalBytes,
              localKind: cached?.localKind ?? 'file',
              recoveryKind: item.recoveryKind,
              sourceMountId: cached?.sourceMountId ?? saved?.mountId,
              sourceMountName: cached?.sourceMountName,
              sourceVault: cached?.sourceVault ?? saved?.remotePath.startsWith('vault:'),
              remotePath: cached?.remotePath ?? (saved && !saved.remotePath.startsWith('vault:') ? saved.remotePath : null),
              localPath: cached?.localPath ?? null,
              startedAt: cached?.startedAt ?? null,
              finishedAt: cached?.finishedAt ?? null,
              speedSamples: cached?.speedSamples ?? [],
              splitProgress: item.splitProgress,
            }
          })
          const resumableIds = new Set(resumable.map((item) => item.id))
          return [
            ...resumable,
            ...restored.filter((item) => !resumableIds.has(item.id)),
            ...current,
          ].sort(
            (left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0),
          )
        })
      })
      .catch((error) => {
        if (active)
          showNotice(commandErrorMessage(error, '无法读取中断的传输任务。'))
      })

    return () => {
      active = false
    }
  }, [authState, holdBatchAdmission, setTransfers, showNotice])

  const startDownload = useCallback(
    async (file: DownloadTarget, mountId: string, targetDirectory: string, batchItem?: TransferItem, onOffer?: () => void) => {
      const transferId = batchItem?.id ?? crypto.randomUUID()
      const generation = accountGeneration.current
      let settled = false
      const handle = await beginDownload(file, mountId, targetDirectory, undefined, transferId, (offer) => {
        if (settled || generation !== accountGeneration.current) return
        onOffer?.()
        setFolderSplitOffers((current) => [...current, { ...offer, transferId, folderName: file.name }])
      })
      const startedAt = Date.now()

      if (batchItem) {
        setTransfers((current) => current.map((item) => item.id === batchItem.id
          ? { ...item, localPath: handle.localPath, startedAt }
          : item))
      } else {
        setTransfers((current) => [{
          id: handle.transferId,
          name: file.splitRestore?.fileName ?? file.name,
          direction: 'download',
          state: 'running',
          bytesTransferred: 0,
          totalBytes: file.splitRestore?.totalBytes ?? file.size ?? null,
          localKind: handle.localKind,
          recoveryKind: handle.localKind === 'folder' ? null : 'byte_resume',
          sourceMountId: mountId,
          sourceMountName: 'mountName' in file && typeof file.mountName === 'string' ? file.mountName : undefined,
          remotePath: file.path,
          localPath: handle.localPath,
          startedAt,
          finishedAt: null,
          speedSamples: [{ recordedAt: startedAt, bytesTransferred: 0 }],
        }, ...current])
        setTransferVisible(true)
      }

      const completion = handle.result.then((result) => {
        setTransfers((current) => current.map((item) => item.id === handle.transferId ? {
          ...item,
          state: 'completed',
          bytesTransferred: result.bytesTransferred,
          integrityStatus: result.integrityStatus,
          totalBytes: item.totalBytes ?? result.bytesTransferred,
          finishedAt: Date.now(),
        } : item))
        announceCompletion(handle.transferId)
      }, (error) => {
        setTransfers((current) => current.map((item) => item.id === handle.transferId ? {
          ...item,
          state: isCommandErrorCode(error, 'transfer_paused') ? 'paused'
            : isCommandErrorCode(error, 'cancelled') ? 'cancelled' : 'failed',
          recoveryKind: splitDownloadCannotResume(error) ? null : item.recoveryKind,
          finishedAt: null,
        } : item))
        showNotice(commandErrorMessage(error, '下载失败，请稍后重试。'))
      }).finally(() => {
        settled = true
        setFolderSplitOffers((current) => {
          const next = current.filter((offer) => offer.transferId !== transferId)
          return next.length === current.length ? current : next
        })
      })
      return { completion }
    },
    [announceCompletion, setTransfers, showNotice],
  )

  const replyFolderSplitOffer = useCallback(async (requestId: string, choice: FolderSplitChoice) => {
    setReplyingToFolderSplit(true)
    try {
      await koofr.replyFolderSplitOffer(requestId, choice)
      setFolderSplitOffers((current) => current.filter((offer) => offer.requestId !== requestId))
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法提交分卷包下载选项，请重试。'))
    } finally {
      setReplyingToFolderSplit(false)
    }
  }, [showNotice])

  const startDownloads = useCallback(async (files: DownloadTarget[], mountId: string, directory: string) => {
    if (admissionOnHold.current) return
    if (files.length < 2) {
      if (files[0]) await startDownload(files[0], mountId, directory)
      return
    }
    const generation = accountGeneration.current
    await koofr.validateDownloadDirectory(directory)
    if (generation !== accountGeneration.current) return
    enqueueBatch(files.map((file) => {
      const folder = !file.splitRestore && isDirectory(file)
      const item: TransferItem = {
        id: crypto.randomUUID(),
        name: file.splitRestore?.fileName ?? file.name,
        direction: 'download',
        state: 'queued',
        bytesTransferred: 0,
        totalBytes: folder ? null : file.splitRestore?.totalBytes ?? file.size ?? null,
        localKind: folder ? 'folder' : 'file',
        recoveryKind: folder ? null : 'byte_resume',
        sourceMountId: mountId,
        remotePath: file.path,
        localPath: directory,
        startedAt: null,
        finishedAt: null,
        speedSamples: [],
      }
      return { item, run: async (releaseAdmission) => {
        const { completion } = await startDownload(file, mountId, directory, item, releaseAdmission)
        return completion
      } }
    }))
  }, [enqueueBatch, startDownload])

  const handleDownload = useCallback(
    async (file: DownloadTarget | DownloadTarget[], mountId: string) => {
      const files = Array.isArray(file) ? file : [file]
      if (files.length === 0 || !mountId) return
      try {
        const downloadSettings = settings
          ? {
              downloadDirectory: settings.downloadDirectory,
              askDownloadLocation: settings.askDownloadLocation,
            }
          : await koofr.getSettings()

        if (
          shouldPromptForFloatingWindow(
            authState === 'signedIn',
            settings !== null,
            settings?.floatingWindowPrompted ?? false,
            false,
          )
        ) {
          void koofr
            .updateNotificationSettings(
              settings?.notifyOnComplete ?? true,
              settings?.notifySound ?? true,
              settings?.trayBadge ?? true,
              settings?.floatingWindowEnabled ?? false,
              true,
              settings?.floatingWindowCompactEnabled ?? true,
              settings?.floatingWindowClickToggleEnabled ?? true,
              settings?.floatingWindowDoubleClickOpenEnabled ?? true,
            )
            .catch(() => {})
        }

        if (downloadSettings.askDownloadLocation) {
          openDownloadDestination(
            files,
            mountId,
            downloadSettings.downloadDirectory,
          )
          return
        }
        await startDownloads(files, mountId, downloadSettings.downloadDirectory)
      } catch (error) {
        if (!isCommandErrorCode(error, 'conflict')
          && !isCommandErrorCode(error, 'invalid_input')
          && !isCommandErrorCode(error, 'local_io_error')) {
          showNotice(commandErrorMessage(error, '无法准备下载，请重试。'))
          return
        }
        openDownloadDestination(
          files,
          mountId,
          '',
          commandErrorMessage(error, '默认下载位置不可用，请选择其他文件夹。'),
        )
      }
    },
    [authState, openDownloadDestination, settings, showNotice, startDownloads],
  )

  const browseDownloadDirectory = useCallback(async () => {
    setDownloadError('')
    try {
      return await koofr.selectDownloadDirectory()
    } catch (error) {
      setDownloadError(
        commandErrorMessage(error, '无法打开下载文件夹选择器。'),
      )
      return null
    }
  }, [])

  const cancelTransfer = useCallback(
    async (transferId: string) => {
      const pending = pendingBatch.current.get(transferId)
      if (pending) {
        pendingBatch.current.delete(transferId)
        pending.discard?.()
        setTransfers((current) => current.map((item) => item.id === transferId
          ? { ...item, state: 'cancelled', recoveryKind: null }
          : item))
        return
      }
      try {
        await koofr.cancelTransfer(transferId)
      } catch (error) {
        showNotice(commandErrorMessage(error, '无法取消这个传输任务。'))
      }
    },
    [setTransfers, showNotice],
  )

  const pauseTransfer = useCallback(
    async (transferId: string) => {
      const pending = pendingBatch.current.get(transferId)
      if (pending) {
        pending.paused = true
        setTransfers((current) => current.map((item) => item.id === transferId ? { ...item, state: 'paused' } : item))
        return
      }
      try {
        await koofr.pauseTransfer(transferId)
      } catch (error) {
        showNotice(commandErrorMessage(error, '无法暂停这个传输任务。'))
      }
    },
    [setTransfers, showNotice],
  )

  const resumeTransfer = useCallback(
    async (transferId: string, revealPanel = true) => {
      const pending = pendingBatch.current.get(transferId)
      if (pending) {
        pending.paused = false
        setTransfers((current) => current.map((item) => item.id === transferId ? { ...item, state: 'queued' } : item))
        if (revealPanel) setTransferVisible(true)
        pumpBatch()
        return
      }
      const resumed = transfersRef.current.find(
        (item) => item.id === transferId,
      )
      const resumedAt = Date.now()
      setTransfers((current) =>
        current.map((item) =>
          item.id === transferId
            ? {
                ...item,
                state: 'queued',
                finishedAt: null,
                speedSamples:
                  item.speedSamples.length > 0
                    ? item.speedSamples
                    : [{ recordedAt: resumedAt, bytesTransferred: item.bytesTransferred }],
              }
            : item,
        ),
      )
      if (revealPanel) setTransferVisible(true)
      try {
        const result = await koofr.resumeTransfer(transferId)
        setTransfers((current) =>
          current.map((item) =>
            item.id === transferId
              ? {
                  ...item,
                  state: 'completed',
                  bytesTransferred: result.bytesTransferred,
                  integrityStatus: result.integrityStatus,
                  totalBytes: item.totalBytes ?? result.bytesTransferred,
                  finishedAt: Date.now(),
                }
              : item,
          ),
        )
        announceCompletion(transferId)
        // Only an upload changes the remote listing. Refresh whatever folder is
        // open now rather than the one that was open when the resume started.
        if (resumed?.direction === 'upload') await refreshCurrentDirectory()
      } catch (error) {
        setTransfers((current) =>
          current.map((item) =>
            item.id === transferId
              ? {
                  ...item,
                  state: isCommandErrorCode(error, 'transfer_paused')
                    ? 'paused'
                    : 'failed',
                  recoveryKind: splitDownloadCannotResume(error) ? null : item.recoveryKind,
                  finishedAt: null,
                }
              : item,
          ),
        )
        showNotice(commandErrorMessage(error, '无法继续这个传输任务。'))
      }
    },
    [announceCompletion, pumpBatch, refreshCurrentDirectory, setTransfers, showNotice],
  )

  const toggleFloatingTransfers = useCallback(() => {
    const currentTransfers = transfersRef.current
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
  }, [pauseTransfer, resumeTransfer, showNotice, syncControlRef])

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

  const discardResumableTransfer = useCallback(
    async (transferId: string) => {
      if (pendingBatch.current.has(transferId)) {
        await cancelTransfer(transferId)
        return
      }
      try {
        await koofr.discardResumableTransfer(transferId)
        setTransfers((current) =>
          current.filter((item) => item.id !== transferId),
        )
      } catch (error) {
        showNotice(commandErrorMessage(error, '无法放弃这个中断任务。'))
      }
    },
    [cancelTransfer, setTransfers, showNotice],
  )

  const clearFinishedTransfers = useCallback(async () => {
    try {
      await koofr.clearFinishedDownloadHistory()
      setTransfers((current) =>
        current.filter(
          (item) =>
            isActiveTransfer(item) ||
            item.state === 'paused' ||
            (item.state === 'failed' && item.recoveryKind !== null),
        ),
      )
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法清除下载历史。'))
    }
  }, [setTransfers, showNotice])

  const openDownloadedFile = useCallback(
    async (transferId: string) => {
      try {
        await koofr.openDownloadedFile(transferId)
      } catch (error) {
        showNotice(commandErrorMessage(error, '无法打开下载的文件。'))
      }
    },
    [showNotice],
  )

  const openDownloadedFolder = useCallback(
    async (transferId: string) => {
      try {
        await koofr.openDownloadedFolder(transferId)
      } catch (error) {
        showNotice(commandErrorMessage(error, '无法打开下载所在的文件夹。'))
      }
    },
    [showNotice],
  )

  const startVaultTransfer = useCallback(
    (transfer: VaultTransferSpec) => {
      const startedAt = Date.now()
      setTransfers((current) => [
        {
          id: transfer.transferId,
          name: transfer.name,
          direction: transfer.direction,
          state: 'running',
          bytesTransferred: 0,
          totalBytes: transfer.totalBytes,
          localKind: 'file',
          recoveryKind: transfer.recoveryKind,
          remotePath: null,
          localPath: transfer.localPath,
          sourceVault: true,
          startedAt,
          finishedAt: null,
          speedSamples: [{ recordedAt: startedAt, bytesTransferred: 0 }],
        },
        ...current,
      ])
      setTransferVisible(true)

      void transfer.result
        .then((result) => {
          setTransfers((current) =>
            current.map((item) =>
              item.id === transfer.transferId
                ? {
                    ...item,
                    state: 'completed',
                    bytesTransferred: result.bytesTransferred,
                    integrityStatus: result.integrityStatus,
                    totalBytes: item.totalBytes ?? result.bytesTransferred,
                    finishedAt: Date.now(),
                  }
                : item,
            ),
          )
          announceCompletion(transfer.transferId)
        })
        .catch((error) => {
          setTransfers((current) =>
            current.map((item) =>
              item.id === transfer.transferId
                ? {
                    ...item,
                    state: isCommandErrorCode(error, 'transfer_paused')
                      ? 'paused'
                      : isCommandErrorCode(error, 'cancelled')
                        ? 'cancelled'
                        : 'failed',
                    finishedAt: null,
                  }
                : item,
            ),
          )
          showNotice(
            commandErrorMessage(
              error,
              transfer.direction === 'upload'
                ? '加密上传失败，请稍后重试。'
                : '加密下载失败，请稍后重试。',
            ),
          )
        })
    },
    [announceCompletion, setTransfers, showNotice],
  )

  const startSelectedUpload = useCallback(
    async (
      selection: LocalFileSelection,
      uploadMountId: string,
      uploadPath: string,
      splitSettings: SplitUploadSettings | null,
      batchItem?: TransferItem,
    ) => {
      const transfer = splitSettings
        ? koofr.uploadSplitFile(
            uploadMountId,
            uploadPath,
            selection.grantId,
            splitSettings,
          )
        : selection.isDirectory
          ? koofr.uploadFolder(uploadMountId, uploadPath, selection.grantId, batchItem?.id)
          : koofr.uploadFile(uploadMountId, uploadPath, selection.grantId, batchItem?.id)
      const startedAt = Date.now()
      if (batchItem) {
        setTransfers((current) => current.map((item) => item.id === batchItem.id
          ? { ...item, startedAt }
          : item))
      } else {
        setTransfers((current) => [{
          id: transfer.transferId,
          name: selection.fileName,
          direction: 'upload',
          state: 'running',
          bytesTransferred: 0,
          totalBytes: null,
          localKind: selection.isDirectory ? 'folder' : 'file',
          recoveryKind: splitSettings ? 'chunk_resume' : selection.isDirectory ? null : 'restart',
          remotePath: null,
          localPath: null,
          startedAt,
          finishedAt: null,
          speedSamples: [{ recordedAt: startedAt, bytesTransferred: 0 }],
          splitProgress:
            splitSettings && selection.fileSize
              ? {
                  completedParts: 0,
                  currentPart: 1,
                  totalParts: Math.ceil(
                    selection.fileSize / splitSettings.partBytes,
                  ),
                  phase: 'parts',
                }
              : undefined,
        }, ...current])
        setTransferVisible(true)
      }

      let result: TransferResult
      try {
        result = await transfer.result
      } catch (error) {
        setTransfers((current) =>
          current.map((item) =>
            item.id === transfer.transferId
              ? {
                  ...item,
                  state: isCommandErrorCode(error, 'transfer_paused')
                    ? 'paused'
                    : isCommandErrorCode(error, 'cancelled')
                      ? 'cancelled'
                      : 'failed',
                }
              : item,
          ),
        )
        showNotice(commandErrorMessage(error, '上传失败，请稍后重试。'))
        if (selection.isDirectory) await refreshDirectoryIfCurrent(uploadMountId, uploadPath)
        return
      }
      setTransfers((current) =>
        current.map((item) =>
          item.id === transfer.transferId
            ? {
                ...item,
                state: 'completed',
                bytesTransferred: result.bytesTransferred,
                integrityStatus: result.integrityStatus,
                totalBytes: item.totalBytes ?? result.bytesTransferred,
                finishedAt: Date.now(),
              }
            : item,
        ),
      )
      announceCompletion(transfer.transferId)
      // The upload may finish long after the user moved on. Refresh the listing
      // only if they are still looking at the folder it went into.
      await refreshDirectoryIfCurrent(uploadMountId, uploadPath)
    },
    [announceCompletion, refreshDirectoryIfCurrent, setTransfers, showNotice],
  )

  const startUploadBatch = useCallback((selections: LocalFileSelection[], mountId: string, path: string) => {
    if (selections.length < 2) {
      if (selections[0]) void startSelectedUpload(selections[0], mountId, path, null)
      return
    }
    enqueueBatch(selections.map((selection) => {
      const item: TransferItem = {
        id: crypto.randomUUID(),
        name: selection.fileName,
        direction: 'upload',
        state: 'queued',
        bytesTransferred: 0,
        totalBytes: selection.fileSize,
        localKind: selection.isDirectory ? 'folder' : 'file',
        recoveryKind: selection.isDirectory ? null : 'restart',
        remotePath: null,
        localPath: null,
        startedAt: null,
        finishedAt: null,
        speedSamples: [],
      }
      return {
        item,
        run: () => startSelectedUpload(selection, mountId, path, null, item),
        discard: () => { void koofr.discardUploadSelection([selection]).catch(() => {}) },
      }
    }))
  }, [enqueueBatch, startSelectedUpload])

  return {
    transfers,
    setTransfers,
    transferVisible,
    setTransferVisible,
    floatingCompletionVersion,
    setFloatingCompletionVersion,
    downloadBusy,
    folderSplitOffer: folderSplitOffers[0],
    replyingToFolderSplit,
    replyFolderSplitOffer,
    setDownloadBusy,
    downloadError,
    setDownloadError,
    startDownloads,
    handleDownload,
    browseDownloadDirectory,
    cancelTransfer,
    pauseTransfer,
    resumeTransfer,
    toggleFloatingTransfers,
    discardResumableTransfer,
    clearFinishedTransfers,
    openDownloadedFile,
    openDownloadedFolder,
    startVaultTransfer,
    startSelectedUpload,
    startUploadBatch,
    holdBatchAdmission,
  }
}
