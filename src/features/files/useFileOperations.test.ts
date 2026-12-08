import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { RemoteFile } from '../../types/backend'
import { useFileOperations } from './useFileOperations'

const moveEntry = vi.hoisted(() => vi.fn())
vi.mock('../../services/koofr', () => ({
  commandErrorMessage: (_error: unknown, fallback: string) => fallback,
  koofr: { moveEntry },
}))

function file(name: string): RemoteFile {
  return {
    name, path: `/from/${name}`, entryType: 'file', modified: 0,
    size: 1, contentType: 'text/plain', hash: '',
  }
}

it('blocks duplicate dispatch and retries only the failed items after a partial move', async () => {
  const first = file('first.txt')
  const second = file('second.txt')
  moveEntry.mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('conflict'))
    .mockResolvedValueOnce(undefined)
  const refreshCurrent = vi.fn(async () => {})
  const showNotice = vi.fn()
  const { result, rerender } = renderHook(
    ({ mountId, path }) => useFileOperations({
      mountId, path, ready: true, operationBusy: false, refreshCurrent, showNotice,
      setOperationBusy: vi.fn(), closeOperation: vi.fn(), refresh: refreshCurrent,
    }),
    { initialProps: { mountId: 'origin', path: '/from' } },
  )
  act(() => result.current.clipboard.stage([first, second], 'cut'))
  expect(result.current.clipboard.canPaste).toBe(false)
  rerender({ mountId: 'destination', path: '/to' })
  act(() => {
    result.current.clipboard.paste()
    result.current.clipboard.paste()
  })
  await waitFor(() => expect(result.current.clipboard.canPaste).toBe(true))
  expect(moveEntry.mock.calls).toEqual([
    ['origin', first.path, 'destination', '/to'],
    ['origin', second.path, 'destination', '/to'],
  ])
  expect(refreshCurrent).toHaveBeenCalledTimes(1)

  act(() => result.current.clipboard.paste())
  await waitFor(() => expect(refreshCurrent).toHaveBeenCalledTimes(2))
  expect(moveEntry.mock.calls.slice(2)).toEqual([
    ['origin', second.path, 'destination', '/to'],
  ])
  expect(result.current.clipboard.canPaste).toBe(false)
})
