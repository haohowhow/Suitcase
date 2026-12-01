import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { FolderSplitOffer, RemoteFile, TransferResult } from '../types/backend'
import { useTransferManager } from './useTransferManager'

const service = vi.hoisted(() => ({
  validateDownloadDirectory: vi.fn().mockResolvedValue(undefined),
  listResumableTransfers: vi.fn().mockResolvedValue([]),
  listDownloadHistory: vi.fn().mockResolvedValue([]),
  onTransferProgress: vi.fn().mockResolvedValue(() => {}),
  cancelTransfer: vi.fn(),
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
    useTransferManager(auth, null, 'koofr', refresh, refresh, showNotice, openDestination),
  { initialProps: { auth: 'signedIn' } })
  await act(async () => { await result.current.startDownloads(files, 'mount-1', 'C:/Downloads') })

  expect(service.validateDownloadDirectory).toHaveBeenCalledTimes(1)
  expect(result.current.transfers).toHaveLength(40)
  expect(service.beginDownload).toHaveBeenCalledTimes(32)
  const waiting = result.current.transfers.find((item) => item.name === '32.txt')!
  await act(async () => { await result.current.cancelTransfer(waiting.id) })
  expect(result.current.transfers.find((item) => item.id === waiting.id)?.state).toBe('cancelled')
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
    useTransferManager(auth, null, 'koofr', refresh, refresh, showNotice, openDestination),
  { initialProps: { auth: 'signedIn' } })
  await act(async () => { await result.current.startDownloads(folders, 'mount-1', 'C:/Downloads') })
  expect(result.current.folderSplitOffer?.folderName).toBe('First')
  await act(async () => { await result.current.replyFolderSplitOffer('First', 'restore') })
  expect(service.replyFolderSplitOffer).toHaveBeenCalledWith('First', 'restore')
  expect(result.current.folderSplitOffer?.folderName).toBe('Second')
  await act(async () => { completions.get('Second')?.() })
  expect(result.current.folderSplitOffer).toBeUndefined()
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
    useTransferManager('signedIn', null, 'koofr', refresh, refresh, showNotice, openDestination),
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
