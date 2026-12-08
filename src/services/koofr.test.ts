import { beforeEach, expect, it, vi } from 'vitest'
import { koofr } from './koofr'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {},
  invoke,
  isTauri: () => true,
}))

it('wraps favorite folder commands and returns their updated lists', async () => {
  invoke.mockClear()
  const folders = [{ mountId: 'mount-1', path: '/Reports', name: 'Reports' }]
  invoke.mockResolvedValueOnce({ folders })
  await expect(koofr.listFavoriteFolders()).resolves.toEqual(folders)
  expect(invoke).toHaveBeenLastCalledWith('list_favorite_folders')

  invoke.mockResolvedValueOnce({ folders })
  await expect(koofr.addFavoriteFolder('mount-1', '/Reports', 'Reports')).resolves.toEqual(folders)
  expect(invoke).toHaveBeenLastCalledWith('add_favorite_folder', {
    mountId: 'mount-1', path: '/Reports', name: 'Reports',
  })

  invoke.mockResolvedValueOnce({ folders: [] })
  await expect(koofr.removeFavoriteFolder('mount-1', '/Reports')).resolves.toEqual([])
  expect(invoke).toHaveBeenLastCalledWith('remove_favorite_folder', {
    mountId: 'mount-1', path: '/Reports',
  })
})

beforeEach(() => {
  invoke.mockReset()
})

it('shares a pending saved login restore and allows a new attempt after failure', async () => {
  const rateLimit = { code: 'authentication_rate_limited', message: 'Try again later.' }
  invoke.mockRejectedValueOnce(rateLimit)
  const first = koofr.restoreSavedLogin()
  const second = koofr.restoreSavedLogin()
  expect(second).toBe(first)
  await expect(first).rejects.toBe(rateLimit)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('restore_saved_login')

  const bootstrap = { session: { authenticated: true, userId: null }, savedEmail: null }
  invoke.mockResolvedValueOnce(bootstrap)
  await expect(koofr.restoreSavedLogin()).resolves.toBe(bootstrap)
  expect(invoke).toHaveBeenCalledTimes(2)
})
