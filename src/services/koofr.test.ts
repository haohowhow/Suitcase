import { expect, it, vi } from 'vitest'
import { koofr } from './koofr'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {},
  invoke,
  isTauri: () => true,
}))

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
