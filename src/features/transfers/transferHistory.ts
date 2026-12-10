import type { DownloadHistoryItem, ResumableTransfer } from '../../types/backend'
import type { TransferItem } from '../../types/files'

export function mergeSavedTransfers(
  current: TransferItem[],
  history: DownloadHistoryItem[],
  checkpoints: ResumableTransfer[],
): TransferItem[] {
  // Events and user actions can update the queue while the disk reads are pending.
  const currentIds = new Set(current.map((item) => item.id))
  const historyById = new Map(history.map((item) => [item.transferId, item]))
  const checkpointIds = new Set(checkpoints.map((item) => item.transferId))
  const restored: TransferItem[] = history
    .filter((item) => item.state !== 'cancelled' && !currentIds.has(item.transferId) && !checkpointIds.has(item.transferId))
    .map((item) => ({
      id: item.transferId,
      name: item.name,
      direction: 'download' as const,
      state: item.state,
      bytesTransferred: item.bytesTransferred,
      totalBytes: item.totalBytes,
      localKind: item.localKind,
      recoveryKind: item.recoveryKind,
      sourceMountId: item.mountId,
      sourceVault: item.remotePath.startsWith('vault:'),
      remotePath: item.remotePath.startsWith('vault:') ? null : item.remotePath,
      localPath: item.localPath,
      startedAt: item.startedAt,
      finishedAt: item.finishedAt,
      speedSamples: item.speedSamples,
      integrityStatus: item.integrityStatus,
    }))
  const resumable: TransferItem[] = checkpoints.filter((item) => !currentIds.has(item.transferId)
    && historyById.get(item.transferId)?.state !== 'cancelled').map((item) => {
    const saved = historyById.get(item.transferId)
    return {
      id: item.transferId,
      name: item.name,
      direction: item.direction,
      state: 'paused' as const,
      bytesTransferred: item.bytesTransferred,
      totalBytes: item.totalBytes,
      localKind: 'file',
      recoveryKind: item.recoveryKind,
      sourceMountId: saved?.mountId,
      sourceVault: saved?.remotePath.startsWith('vault:'),
      remotePath: saved && !saved.remotePath.startsWith('vault:') ? saved.remotePath : null,
      localPath: null,
      startedAt: null,
      finishedAt: null,
      speedSamples: [],
      splitProgress: item.splitProgress,
    }
  })
  return [
    ...resumable,
    ...restored,
    ...current,
  ].sort(
    (left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0),
  )
}
