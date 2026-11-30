import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { RemoteFile, TransferResult } from '../types/backend'
import { useTransferManager } from './useTransferManager'

const service = vi.hoisted(() => ({
  validateDownloadDirectory: vi.fn().mockResolvedValue(undefined),
  listResumableTransfers: vi.fn().mockResolvedValue([]),
  listDownloadHistory: vi.fn().mockResolvedValue([]),
  onTransferProgress: vi.fn().mockResolvedValue(() => {}),
  cancelTransfer: vi.fn(),
  beginDownload: vi.fn(),
}))

vi.mock('../services/koofr', () => ({
  koofr: service,
  isTauriRuntime: () => false,
  commandErrorMessage: (_error: unknown, fallback: string) => fallback,
  isCommandErrorCode: () => false,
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
