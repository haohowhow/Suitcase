import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as service from '../services/koofr'
import { useFavoriteFolders } from './useFavoriteFolders'

vi.mock('../services/koofr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/koofr')>()
  return {
    ...actual,
    koofr: {
      listFavoriteFolders: vi.fn(),
      addFavoriteFolder: vi.fn(),
      removeFavoriteFolder: vi.fn(),
    },
  }
})

const folders = [{ mountId: 'mount-1', path: '/Reports', name: 'Reports' }]
const list = vi.mocked(service.koofr.listFavoriteFolders)
const add = vi.mocked(service.koofr.addFavoriteFolder)
const remove = vi.mocked(service.koofr.removeFavoriteFolder)

describe('useFavoriteFolders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    list.mockResolvedValue(folders)
    add.mockResolvedValue(folders)
    remove.mockResolvedValue([])
  })

  it('loads for the active account and clears when signed out', async () => {
    const onError = vi.fn()
    const { result, rerender } = renderHook(
      ({ enabled }) => useFavoriteFolders(enabled, onError),
      { initialProps: { enabled: true } },
    )
    await waitFor(() => expect(result.current.folders).toEqual(folders))
    expect(onError).not.toHaveBeenCalled()

    rerender({ enabled: false })
    expect(result.current.folders).toEqual([])
    expect(list).toHaveBeenCalledOnce()
  })

  it('adds and removes without mutating the previous list', async () => {
    const { result } = renderHook(() => useFavoriteFolders(true, vi.fn()))
    await waitFor(() => expect(result.current.folders).toEqual(folders))

    await act(async () => {
      expect(await result.current.add('mount-1', '/Reports', 'Reports')).toBe(true)
    })
    expect(add).toHaveBeenCalledWith('mount-1', '/Reports', 'Reports')
    expect(result.current.folders).toEqual(folders)

    await act(async () => {
      expect(await result.current.remove('mount-1', '/Reports')).toBe(true)
    })
    expect(remove).toHaveBeenCalledWith('mount-1', '/Reports')
    expect(result.current.folders).toEqual([])
  })

  it('reports safe errors without claiming a successful update', async () => {
    add.mockRejectedValueOnce({ code: 'not_found', message: 'Folder not found.' })
    const onError = vi.fn()
    const { result } = renderHook(() => useFavoriteFolders(true, onError))
    await waitFor(() => expect(result.current.folders).toEqual(folders))

    await act(async () => {
      expect(await result.current.add('mount-1', '/Missing', 'Missing')).toBe(false)
    })
    expect(onError).toHaveBeenCalledWith('Folder not found.')
    expect(result.current.folders).toEqual(folders)
  })

  it('ignores a stale account response after sign-out', async () => {
    let resolveList: ((value: typeof folders) => void) | undefined
    list.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve }))
    const { result, rerender } = renderHook(
      ({ enabled }) => useFavoriteFolders(enabled, vi.fn()),
      { initialProps: { enabled: true } },
    )
    rerender({ enabled: false })
    await act(async () => { resolveList?.(folders) })
    expect(result.current.folders).toEqual([])
  })
})
