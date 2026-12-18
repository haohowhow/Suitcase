import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AppSidebar } from './AppSidebar'

describe('AppSidebar', () => {
  it('routes primary views, toggles transfers, and navigates to places from the storage card', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const onToggleTransfers = vi.fn()
    const onSettingsClick = vi.fn()
    const onShortcutsClick = vi.fn()
    const onHelpClick = vi.fn()
    const onLogoutClick = vi.fn()

    render(
      <AppSidebar
        activeView="files"
        onSelect={onSelect}
        transferVisible={false}
        activeTransferCount={3}
        onToggleTransfers={onToggleTransfers}
        syncActiveCount={1}
        syncIssueCount={2}
        fileToolsActive
        mountCount={3}
        onSettingsClick={onSettingsClick}
        onShortcutsClick={onShortcutsClick}
        onLogoutClick={onLogoutClick}
        onHelpClick={onHelpClick}
        storageName="Koofr"
        storageUsed={2500}
        storageTotal={10000}
      />,
    )

    const toggle = screen.getByRole('button', { name: '收起侧边栏' })
    const tools = screen.getByRole('button', { name: /文件工具/ })
    await user.click(tools)
    await user.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('button', { name: '展开侧边栏' })).toBe(toggle)
    await user.click(screen.getByRole('button', { name: '最近的文件' }))
    expect(onSelect).toHaveBeenCalledWith('recent')
    await user.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(tools.getAttribute('aria-expanded')).toBe('false')

    expect(screen.getByLabelText('2 个同步问题')).not.toBeNull()
    expect(screen.getByLabelText('文件工具正在扫描')).not.toBeNull()
    expect(screen.getByRole('button', { name: '传输队列，3 项进行中' })).not.toBeNull()
    expect(screen.queryByRole('button', { name: '外观主题' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '共享' }))
    expect(onSelect).toHaveBeenCalledWith('shared')

    await user.click(screen.getByRole('button', { name: '私人保险箱' }))
    expect(onSelect).toHaveBeenCalledWith('vault')

    await user.click(screen.getByRole('button', { name: '传输队列，3 项进行中' }))
    expect(onToggleTransfers).toHaveBeenCalledTimes(1)

    await user.click(screen.getByTitle('查看已连接存储'))
    expect(onSelect).toHaveBeenCalledWith('places')

    await user.click(screen.getByRole('button', { name: '设置' }))
    expect(onSettingsClick).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '快捷键' }))
    expect(onShortcutsClick).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '帮助与反馈' }))
    expect(onHelpClick).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '退出登录' }))
    expect(onLogoutClick).toHaveBeenCalledTimes(1)
  })

  it('navigates pinned folders and unpins without triggering navigation', async () => {
    const user = userEvent.setup()
    const onOpenFavoriteFolder = vi.fn()
    const onRemoveFavoriteFolder = vi.fn()
    const folders = [{ mountId: 'mount-1', path: '/Reports', name: 'Reports' }]

    render(
      <AppSidebar
        activeView="files"
        activeFavoriteLocation={{ mountId: 'mount-1', path: '/Reports' }}
        favoriteFolders={folders}
        onOpenFavoriteFolder={onOpenFavoriteFolder}
        onRemoveFavoriteFolder={onRemoveFavoriteFolder}
        onSelect={vi.fn()}
        transferVisible={false}
        activeTransferCount={0}
        onToggleTransfers={vi.fn()}
        syncActiveCount={0}
        syncIssueCount={0}
        mountCount={1}
        onSettingsClick={vi.fn()}
        onLogoutClick={vi.fn()}
        onHelpClick={vi.fn()}
        storageName="Koofr"
        storageUsed={2500}
        storageTotal={10000}
      />,
    )

    const open = screen.getByRole('button', { name: 'Reports' })
    expect(open.getAttribute('aria-current')).toBe('page')
    await user.click(open)
    expect(onOpenFavoriteFolder).toHaveBeenCalledWith('mount-1', '/Reports')

    await user.click(screen.getByRole('button', { name: '取消固定 Reports' }))
    expect(onRemoveFavoriteFolder).toHaveBeenCalledWith(folders[0])
    expect(onOpenFavoriteFolder).toHaveBeenCalledOnce()
  })

  it('shows an empty-state hint when no folders are pinned', () => {
    render(
      <AppSidebar
        activeView="files"
        onSelect={vi.fn()}
        transferVisible={false}
        activeTransferCount={0}
        onToggleTransfers={vi.fn()}
        syncActiveCount={0}
        syncIssueCount={0}
        mountCount={1}
        onSettingsClick={vi.fn()}
        onLogoutClick={vi.fn()}
        onHelpClick={vi.fn()}
        storageName="Koofr"
        storageUsed={2500}
        storageTotal={10000}
      />,
    )
    expect(screen.getByText('固定常用文件夹，以便快速访问')).not.toBeNull()
    expect(screen.queryByRole('navigation', { name: '收藏夹导航' })).toBeNull()
  })

  it('routes primary views, toggles transfers, and navigates to places from the storage card', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const onToggleTransfers = vi.fn()
    const onSettingsClick = vi.fn()
    const onShortcutsClick = vi.fn()
    const onHelpClick = vi.fn()
    const onLogoutClick = vi.fn()

    render(
      <AppSidebar
        activeView="files"
        onSelect={onSelect}
        transferVisible={false}
        activeTransferCount={3}
        onToggleTransfers={onToggleTransfers}
        syncActiveCount={1}
        syncIssueCount={2}
        fileToolsActive
        mountCount={3}
        onSettingsClick={onSettingsClick}
        onShortcutsClick={onShortcutsClick}
        onLogoutClick={onLogoutClick}
        onHelpClick={onHelpClick}
        storageName="Koofr"
        storageUsed={2500}
        storageTotal={10000}
      />,
    )

    expect(screen.getByLabelText('2 个同步问题')).not.toBeNull()
    expect(screen.getByLabelText('文件工具正在扫描')).not.toBeNull()
    expect(screen.getByRole('button', { name: '传输队列，3 项进行中' })).not.toBeNull()
    expect(screen.queryByRole('button', { name: '外观主题' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '共享' }))
    expect(onSelect).toHaveBeenCalledWith('shared')

    await user.click(screen.getByRole('button', { name: '私人保险箱' }))
    expect(onSelect).toHaveBeenCalledWith('vault')

    await user.click(screen.getByRole('button', { name: '传输队列，3 项进行中' }))
    expect(onToggleTransfers).toHaveBeenCalledTimes(1)

    await user.click(screen.getByTitle('查看已连接存储'))
    expect(onSelect).toHaveBeenCalledWith('places')

    await user.click(screen.getByRole('button', { name: '设置' }))
    expect(onSettingsClick).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '快捷键' }))
    expect(onShortcutsClick).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '帮助与反馈' }))
    expect(onHelpClick).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '退出登录' }))
    expect(onLogoutClick).toHaveBeenCalledTimes(1)
  })

  it('routes file tools directly from the collapsible sidebar section and renders counts', async () => {
    const user = userEvent.setup()
    const onSelectFileTool = vi.fn()

    render(
      <AppSidebar
        activeView="fileTools"
        activeFileTool="insights"
        onSelect={vi.fn()}
        onSelectFileTool={onSelectFileTool}
        fileToolsBadges={{ empty: 4, duplicates: 2 }}
        transferVisible={false}
        activeTransferCount={0}
        onToggleTransfers={vi.fn()}
        syncActiveCount={0}
        syncIssueCount={0}
        fileToolsActive
        mountCount={1}
        onSettingsClick={vi.fn()}
        onLogoutClick={vi.fn()}
        onHelpClick={vi.fn()}
        storageName="Koofr"
        storageUsed={2500}
        storageTotal={10000}
      />,
    )

    const toggle = screen.getByRole('button', { name: /文件工具/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByLabelText('文件工具正在扫描')).not.toBeNull()

    const insightsBtn = screen.getByRole('button', { name: '存储洞察' })
    expect(insightsBtn.getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: /空文件夹/ }).textContent).toContain('4')
    expect(screen.getByRole('button', { name: /重复文件/ }).textContent).toContain('2')

    await user.click(screen.getByRole('button', { name: '批量重命名' }))
    expect(onSelectFileTool).toHaveBeenCalledWith('rename')

    await user.click(screen.getByRole('button', { name: '空间占用' }))
    expect(onSelectFileTool).toHaveBeenCalledWith('usage')

    await user.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByLabelText('文件工具正在扫描')).not.toBeNull()
    expect(document.querySelector('.nav-glide-pill')).not.toBeNull()
    expect(document.querySelector('.sidebar__section--collapsed .sidebar__collapsible')).not.toBeNull()
  })
})
