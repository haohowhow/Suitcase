import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { KeyboardShortcutsContent, KeyboardShortcutsModal } from './KeyboardShortcuts'

describe('KeyboardShortcuts', () => {
  it('renders all four shortcut groups and protects non-Chinese keycaps from translation', () => {
    render(<KeyboardShortcutsContent />)

    expect(screen.getByRole('region', { name: '全局与导航' })).not.toBeNull()
    expect(screen.getByRole('region', { name: '文件浏览与选择' })).not.toBeNull()
    expect(screen.getByRole('region', { name: '文件与文件夹操作' })).not.toBeNull()
    expect(screen.getByRole('region', { name: '文件预览' })).not.toBeNull()

    const f2Key = screen.getAllByText('F2').find((el) => el.tagName === 'KBD')
    const homeKey = screen.getAllByText('Home').find((el) => el.tagName === 'KBD')
    const spaceKey = screen.getAllByText('空格').find((el) => el.tagName === 'KBD')
    expect(f2Key?.getAttribute('translate')).toBe('no')
    expect(homeKey?.getAttribute('translate')).toBe('no')
    expect(spaceKey?.hasAttribute('translate')).toBe(false)
  })

  it('filters shortcuts by Chinese text, English translation, key combo, and category pills', async () => {
    const user = userEvent.setup()
    render(<KeyboardShortcutsContent />)
    const search = screen.getByRole('searchbox', { name: '搜索快捷键' })

    await user.type(search, '重命名')
    expect(screen.getByText('重命名所选项目')).not.toBeNull()
    expect(screen.queryByRole('region', { name: '文件预览' })).toBeNull()

    await user.clear(search)
    await user.type(search, 'rename')
    expect(screen.getByText('重命名所选项目')).not.toBeNull()

    await user.clear(search)
    await user.type(search, 'Ctrl+Shift+N')
    const filesGroup = screen.getByRole('region', { name: '文件与文件夹操作' })
    expect(within(filesGroup).getByText('在当前位置新建文件夹')).not.toBeNull()

    await user.clear(search)
    await user.click(screen.getByRole('button', { name: '文件预览' }))
    expect(screen.getByRole('region', { name: '文件预览' })).not.toBeNull()
    expect(screen.queryByRole('region', { name: '全局与导航' })).toBeNull()

    await user.type(search, 'zzzz-nonexistent-shortcut')
    expect(screen.getByText('没有匹配的快捷键')).not.toBeNull()
  })

  it('clears a non-empty search on Escape before dismissing the modal', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<KeyboardShortcutsModal onClose={onClose} />)

    const search = screen.getByRole<HTMLInputElement>('searchbox', { name: '搜索快捷键' })
    await user.type(search, 'F2')
    expect(search.value).toBe('F2')

    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search.value).toBe('')
    expect(onClose).not.toHaveBeenCalled()

    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
