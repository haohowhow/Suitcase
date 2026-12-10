import { expect, it } from 'vitest'
import type { DownloadHistoryItem, ResumableTransfer } from '../../types/backend'
import type { TransferItem } from '../../types/files'
import { mergeSavedTransfers } from './transferHistory'

it('keeps live progress and uses one paused row for a matching history and checkpoint', () => {
  const live: TransferItem = {
    id: 'live', name: 'live.bin', direction: 'download', state: 'running',
    bytesTransferred: 80, totalBytes: 100, localKind: 'file', recoveryKind: 'byte_resume',
    remotePath: '/live.bin', localPath: null, startedAt: 1, finishedAt: null, speedSamples: [],
  }
  const checkpoint: ResumableTransfer = {
    transferId: 'saved', name: 'saved.bin', direction: 'download',
    bytesTransferred: 10, totalBytes: 100, recoveryKind: 'byte_resume',
  }
  const history: DownloadHistoryItem = {
    transferId: 'saved', name: 'saved.bin', state: 'failed',
    bytesTransferred: 25, totalBytes: 100, localKind: 'file', recoveryKind: null,
    mountId: 'mount', remotePath: '/saved.bin', localPath: 'C:/Downloads/saved.bin',
    startedAt: 0, finishedAt: null, speedSamples: [], integrityStatus: 'notRequested',
  }
  const rows = mergeSavedTransfers([live], [history], [checkpoint, {
    ...checkpoint, transferId: live.id, bytesTransferred: 60,
  }])

  expect(rows).toHaveLength(2)
  expect(rows[0]).toBe(live)
  expect(rows[1]).toMatchObject({
    id: 'saved', state: 'paused', recoveryKind: 'byte_resume',
    bytesTransferred: 10, sourceMountId: 'mount', remotePath: '/saved.bin',
  })
})

it('leaves cancelled downloads out of restored history and recovery rows', () => {
  const history: DownloadHistoryItem = {
    transferId: 'cancelled', name: 'cancelled.bin', state: 'cancelled',
    bytesTransferred: 25, totalBytes: 100, localKind: 'file', recoveryKind: null,
    mountId: 'mount', remotePath: '/cancelled.bin', localPath: 'C:/Downloads/cancelled.bin',
    startedAt: 1, finishedAt: 2, speedSamples: [], integrityStatus: 'notRequested',
  }
  const checkpoint: ResumableTransfer = {
    transferId: history.transferId, name: history.name, direction: 'download',
    bytesTransferred: 25, totalBytes: 100, recoveryKind: 'byte_resume',
  }

  expect(mergeSavedTransfers([], [history], [])).toEqual([])
  expect(mergeSavedTransfers([], [history], [checkpoint])).toEqual([])
})
