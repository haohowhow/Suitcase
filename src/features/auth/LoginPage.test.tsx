import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { LoginPage } from './LoginPage'

it('keeps login fields labelled and clears the submitted password', async () => {
  const user = userEvent.setup()
  const login = vi.fn().mockResolvedValue(undefined)
  render(<LoginPage initialEmail="" busy={false} error="" onLogin={login} onThemeClick={vi.fn()} />)
  await user.type(screen.getByLabelText('邮箱地址'), 'demo@example.invalid')
  const password = screen.getByLabelText('应用专用密码') as HTMLInputElement
  await user.type(password, 'sample{Enter}')
  await waitFor(() => expect(password.value).toBe(''))
  expect(login).toHaveBeenCalledOnce()
})
