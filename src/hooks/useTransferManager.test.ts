import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { FolderSplitOffer, RemoteFile, TransferProgress, TransferResult } from '../types/backend'
import { useTransferManager } from './useTransferManager'

const service = vi.hoisted(() => ({
  validateDownloadDirectory: vi.fn().mockResolvedValue(undefined),
  listResumableTransfers: vi.fn().mockResolvedValue([]),
  listDownloadHistory: vi.fn().mockResolvedValue([]),
  onTransferProgress: vi.fn().mockResolvedValue(() => {}),
  cancelTransfer: vi.fn(),
  resumeTransfer: vi.fn(),
  discardResumableTransfer: vi.fn(),
  replyFolderSplitOffer: vi.fn().mockResolvedValue(true),
  getSettings: vi.fn().mockResolvedValue({ askDownloadLocation: false, downloadDirectory: 'C:/Downloads' }),
  beginDownload: vi.fn(),
}))

vi.mock('../services/koofr', () => ({
  koofr: service,
  isTauriRuntime: () => false,
  commandErrorMessage: (_error: unknown, fallback: string) => fallback,
  isCommandErrorCode: (error: { code?: string }, code: string) => error?.code === code,
  showTransferNotification: vi.fn(),
}))
vi.mock('../features/transfers/beginDownload', () => ({ beginDownload: service.beginDownload }))

it('queues every selected item while limiting dispatch and cancelling waiting items locally', async () => {
  const completions = new Map<string, () => void>()
  service.beginDownload.mockImplementation(async (_file: RemoteFile, _mount: string, _path: string, _policy, id: string) => ({
    transferId: id,
    localPath: 'C:/Downloads',
    localKind: 'file',
    result: new Promise<TransferResult>((resolve) => {
      completions.set(id, () => resolve({ transferId: id, bytesTransferred: 1, file: null, integrityStatus: 'notRequested' }))
    }),
  }))
  const files: RemoteFile[] = Array.from({ length: 40 }, (_, index) => ({
    name: `${index}.txt`, path: `/${index}.txt`, entryType: 'file',
    size: 1, modified: 0, hash: '', contentType: 'text/plain',
  }))
  const refresh = async () => {}
  const showNotice = vi.fn()
  const openDestination = vi.fn()
  const { result, rerender } = renderHook(({ auth }) =>
    useTransferManager(auth, null, refresh, refresh, showNotice, openDestination),
  { initialProps: { auth: 'signedIn' } })
  await act(async () => { await result.current.startDownloads(files, 'mount-1', 'C:/Downloads') })

  expect(service.validateDownloadDirectory).toHaveBeenCalledTimes(1)
  expect(result.current.transfers).toHaveLength(40)
  expect(service.beginDownload).toHaveBeenCalledTimes(32)
  const waiting = result.current.transfers.find((item) => item.name === '32.txt')!
  await act(async () => { await result.current.cancelTransfer(waiting.id) })
  expect(result.current.transfers.some((item) => item.id === waiting.id)).toBe(false)
  expect(service.cancelTransfer).not.toHaveBeenCalled()

  const [completedId, complete] = completions.entries().next().value!
  act(() => { result.current.holdBatchAdmission(true) })
  await act(async () => { complete() })
  expect(service.beginDownload).toHaveBeenCalledTimes(32)
  act(() => { result.current.holdBatchAdmission(false) })
  await waitFor(() => expect(service.beginDownload).toHaveBeenCalledTimes(33))
  expect(service.beginDownload.mock.calls[32][0].name).toBe('33.txt')
  expect(result.current.transfers.find((item) => item.id === completedId)?.state).toBe('completed')

  rerender({ auth: 'signedOut' })
  await act(async () => { for (const resolve of completions.values()) resolve() })
  expect(service.beginDownload).toHaveBeenCalledTimes(33)
})

it.each([
  'event first',
  'command result only',
  'registration after cancel response',
  'registration before cancel response',
])('removes a cancelled resumed download (%s)', async (order) => {
  const transferId = 'paused-download'
  const refresh = async () => {}
  const showNotice = vi.fn()
  service.listResumableTransfers.mockResolvedValueOnce([{
    transferId, name: 'download.bin', direction: 'download',
    bytesTransferred: 10, totalBytes: 20, recoveryKind: 'byte_resume',
  }])
  let emitProgress!: (progress: TransferProgress) => void
  service.onTransferProgress.mockImplementationOnce(async (listener) => {
    emitProgress = listener
    return () => {}
  })
  let finishCancellation!: () => void
  service.resumeTransfer.mockReturnValueOnce(new Promise((_resolve, reject) => {
    finishCancellation = () => reject({ code: 'cancelled' })
  }))
  const registrationRace = order.startsWith('registration')
  let finishInitialRequest!: (accepted: boolean) => void
  service.cancelTransfer.mockReturnValueOnce(new Promise((resolve) => {
    finishInitialRequest = resolve
  }))
  if (registrationRace) service.cancelTransfer.mockResolvedValueOnce(true)
  const initialCalls = service.cancelTransfer.mock.calls.length
  const { result } = renderHook(() =>
    useTransferManager('signedIn', null, refresh, refresh, showNotice, vi.fn()),
  )
  await waitFor(() => expect(result.current.transfers[0]?.state).toBe('paused'))

  let resume!: Promise<void>
  act(() => { resume = result.current.resumeTransfer(transferId) })
  expect(result.current.transfers[0]?.state).toBe('queued')
  const progress: TransferProgress = { transferId, direction: 'download', state: 'queued', bytesTransferred: 10, totalBytes: 20 }
  await act(async () => {
    const cancellation = result.current.cancelTransfer(transferId)
    await result.current.cancelTransfer(transferId)
    if (order === 'registration before cancel response') emitProgress(progress)
    finishInitialRequest(!registrationRace)
    await cancellation
    if (order === 'registration after cancel response') emitProgress(progress)
  })
  const expectedCalls = registrationRace ? [[transferId], [transferId]] : [[transferId]]
  expect(service.cancelTransfer.mock.calls.slice(initialCalls)).toEqual(expectedCalls)
  const reportsCancellation = order !== 'command result only'
  if (reportsCancellation) act(() => { emitProgress({ ...progress, state: 'cancelled' }) })
  expect(result.current.transfers).toHaveLength(reportsCancellation ? 0 : 1)
  await act(async () => { finishCancellation(); await resume })
  act(() => { emitProgress({ ...progress, state: 'running' }) })
  expect(result.current.transfers).toEqual([])
  expect(showNotice).not.toHaveBeenCalled()
})

it('removes a stale recovery row when the checkpoint is already gone', async () => {
  const transferId = 'missing-checkpoint'
  const refresh = async () => {}
  const showNotice = vi.fn()
  service.listResumableTransfers.mockResolvedValueOnce([{
    transferId, name: 'download.bin', direction: 'download',
    bytesTransferred: 10, totalBytes: 20, recoveryKind: 'byte_resume',
  }])
  service.discardResumableTransfer.mockRejectedValueOnce({ code: 'not_found' })
  const { result } = renderHook(() =>
    useTransferManager('signedIn', null, refresh, refresh, showNotice, vi.fn()),
  )
  await waitFor(() => expect(result.current.transfers[0]?.state).toBe('paused'))
  await act(async () => { await result.current.discardResumableTransfer(transferId) })
  expect(result.current.transfers).toEqual([])
  expect(showNotice).not.toHaveBeenCalled()
})

it('queues folder split prompts and removes them after a reply or a cancelled transfer', async () => {
  const completions = new Map<string, () => void>()
  service.beginDownload.mockImplementation(async (file: RemoteFile, _mount: string, _path: string, _policy, id: string, offer: (offer: FolderSplitOffer) => void) => {
    offer({ requestId: file.name, packageCount: 2 })
    return {
      transferId: id,
      localPath: 'C:/Downloads',
      localKind: 'folder',
      result: new Promise<TransferResult>((_resolve, reject) => {
        completions.set(file.name, () => reject({ code: 'cancelled' }))
      }),
    }
  })
  const folders: RemoteFile[] = ['First', 'Second'].map((name) => ({
    name, path: `/${name}`, entryType: 'dir', size: 0, modified: 0, hash: '', contentType: '',
  }))
  const refresh = async () => {}
  const showNotice = vi.fn()
  const openDestination = vi.fn()
  const { result, rerender } = renderHook(({ auth }) =>
    useTransferManager(auth, null, refresh, refresh, showNotice, openDestination),
  { initialProps: { auth: 'signedIn' } })
  await act(async () => { await result.current.startDownloads(folders, 'mount-1', 'C:/Downloads') })
  expect(result.current.folderSplitOffer?.folderName).toBe('First')
  await act(async () => { await result.current.replyFolderSplitOffer('First', 'restore') })
  expect(service.replyFolderSplitOffer).toHaveBeenCalledWith('First', 'restore')
  expect(result.current.folderSplitOffer?.folderName).toBe('Second')
  await act(async () => { completions.get('Second')?.() })
  expect(result.current.folderSplitOffer).toBeUndefined()
  expect(result.current.transfers.map((item) => item.name)).toEqual(['First'])
  expect(showNotice).not.toHaveBeenCalled()
  await act(async () => { completions.get('First')?.() })

  await act(async () => { await result.current.startDownloads([folders[0]], 'mount-1', 'C:/Downloads') })
  expect(result.current.folderSplitOffer?.folderName).toBe('First')
  rerender({ auth: 'signedOut' })
  expect(result.current.folderSplitOffer).toBeUndefined()
  await act(async () => { completions.get('First')?.() })
})

it('reports remote preparation failures directly and reopens the destination only for local errors', async () => {
  const refresh = async () => {}
  const showNotice = vi.fn()
  const openDestination = vi.fn()
  const { result } = renderHook(() =>
    useTransferManager('signedIn', null, refresh, refresh, showNotice, openDestination),
  )
  const file = {
    name: 'Package', path: '/Package', entryType: 'dir', size: 0, modified: 0, hash: '', contentType: '',
    splitRestore: { fileName: 'video.mp4', totalBytes: 8, manifestSha256: 'a'.repeat(64) },
  }
  for (const code of ['network_error', 'not_found', 'not_authenticated', 'forbidden', 'remote_error']) {
    service.beginDownload.mockRejectedValueOnce({ code })
    await act(async () => { await result.current.handleDownload(file, 'mount-1') })
  }
  expect(openDestination).not.toHaveBeenCalled()
  expect(showNotice).toHaveBeenCalledTimes(5)

  service.beginDownload.mockRejectedValueOnce({ code: 'conflict' })
  await act(async () => { await result.current.handleDownload(file, 'mount-1') })
  expect(openDestination).toHaveBeenCalledWith([file], 'mount-1', '', expect.any(String))
})
