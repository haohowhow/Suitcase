import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ToolbarHint } from './ToolbarHint'

describe('ToolbarHint', () => {
  it('shows label and shortcut on keyboard focus and dismisses on Escape', async () => {
    render(<><ToolbarHint /><div className="selection-toolbar">
      <button data-key="F2">重命名</button>
    </div></>)
    const button = screen.getByRole('button', { name: '重命名' })
    button.focus()
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/重命名\s+F2/)
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('uses the accessible name on hover and hides on leave', async () => {
    render(<><ToolbarHint /><div className="top-actions">
      <button aria-label="选择上传方式">上传</button>
    </div></>)
    const button = screen.getByRole('button')
    fireEvent.mouseOver(button)
    expect((await screen.findByRole('tooltip')).textContent).toBe('选择上传方式')
    fireEvent.mouseOut(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
