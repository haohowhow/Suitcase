import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import * as koofrService from '../../services/koofr'
import type { RemoteFile } from '../../types/backend'
import { FileWorkspace } from './FileWorkspace'

const defaultCallbacks = {
  onMountChange: vi.fn(),
  onNavigate: vi.fn(),
  onRefresh: vi.fn(),
  onCreateFolder: vi.fn(),
  onUpload: vi.fn(),
  onDownload: vi.fn(),
  onPreview: vi.fn(),
  onShare: vi.fn(),
  onRename: vi.fn(),
  onMove: vi.fn(),
  onCopy: vi.fn(),
  onDelete: vi.fn(),
}

function mockFileListBounds(height = 200, scrollHeight = height) {
  const list = screen.getByRole('grid')
  Object.defineProperties(list, {
    clientWidth: { value: 400 }, clientHeight: { value: height }, scrollHeight: { value: scrollHeight },
  })
  vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 100, 400, height))
  Array.from(list.querySelectorAll('[data-selection-path]')).forEach((row, index) => {
    vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() =>
      new DOMRect(32, 132 + index * 32 - list.scrollTop, 376, 32),
    )
  })
  return list
}

function mousePoint(clientX: number, clientY: number) {
  return { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX, clientY }
}

describe('FileWorkspace', () => {
  const selectableFiles: RemoteFile[] = ['a.txt', 'b.txt', 'c.txt'].map((name) => ({
    name, entryType: 'file', path: `/${name}`, modified: 0, size: 3, contentType: 'text/plain', hash: '',
  }))
  const workspaceProps = {
    mounts: [], activeMountId: 'mount-1', path: '/', files: selectableFiles,
    lastSyncedAt: null, loading: false, error: '', ...defaultCallbacks,
  }

  it('keeps folder actions next to selection controls and separate from navigation', async () => {
    const user = userEvent.setup()
    const { container } = render(<FileWorkspace {...workspaceProps} />)
    await user.click(screen.getAllByRole('checkbox')[1])
    const actions = within(container.querySelector<HTMLElement>('.workspace__heading-row')!)
    expect(actions.getByRole('button', { name: '新建文件夹' })).toBeTruthy()
    expect(actions.getByRole('button', { name: '选择上传方式' })).toBeTruthy()
    expect(actions.getByRole('button', { name: '重命名' }).dataset.key).toBe('F2')
    await user.click(actions.getByRole('button', { name: '清除选择' }))
    expect(actions.queryByRole('button', { name: '重命名' })).toBeNull()
  })

  it('pins and unpins the current folder from the toolbar and blank-area menu', async () => {
    const user = userEvent.setup()
    const onTogglePinCurrentFolder = vi.fn()
    const props = {
      ...workspaceProps,
      path: '/Reports',
      onTogglePinCurrentFolder,
      isCurrentFolderPinned: false,
    }
    const view = render(<FileWorkspace {...props} />)
    await user.click(screen.getByRole('button', { name: '固定' }))
    expect(onTogglePinCurrentFolder).toHaveBeenCalledOnce()

    view.rerender(<FileWorkspace {...props} isCurrentFolderPinned />)
    const unpin = screen.getByRole('button', { name: '已固定' })
    expect(unpin.getAttribute('aria-pressed')).toBe('true')
    await user.click(unpin)
    expect(onTogglePinCurrentFolder).toHaveBeenCalledTimes(2)

    fireEvent.contextMenu(screen.getByRole('grid'))
    await user.click(screen.getByRole('menuitem', { name: '取消固定当前文件夹' }))
    expect(onTogglePinCurrentFolder).toHaveBeenCalledTimes(3)
  })

  it('offers pinning only for a single selected folder', async () => {
    const user = userEvent.setup()
    const onTogglePinFolder = vi.fn()
    const folder = { ...selectableFiles[0], name: 'Reports', path: '/Reports', entryType: 'dir' as const }
    render(
      <FileWorkspace
        {...workspaceProps}
        files={[folder]}
        onTogglePinCurrentFolder={vi.fn()}
        onTogglePinFolder={onTogglePinFolder}
        isFolderPinned={(file) => file.path === folder.path}
      />,
    )
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Reports' }))
    await user.click(screen.getByRole('menuitem', { name: '取消固定' }))
    expect(onTogglePinFolder).toHaveBeenCalledWith(folder)

    fireEvent.contextMenu(screen.getByRole('grid'))
    expect(screen.queryByRole('menuitem', { name: '取消固定' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: '固定当前文件夹到收藏夹' })).not.toBeNull()
  })

  it('renders the original type immediately for the default package name and cancels on navigation', () => {
    const name = 'Video.mp4.parts'
    const folder = { ...selectableFiles[0], name, path: `/${name}`, entryType: 'dir' }
    let scanSignal: AbortSignal | undefined
    const runtime = vi.spyOn(koofrService, 'isTauriRuntime').mockReturnValue(true)
    const scan = vi.spyOn(koofrService.koofr, 'scanSplitPackages').mockImplementation((_mount, _items, signal) => {
      scanSignal = signal
      return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    })
    try {
      const view = render(<FileWorkspace {...workspaceProps} files={[folder]} />)
      expect(screen.getByRole('button', { name }).querySelector('[data-file-kind="video"]')).toBeTruthy()
      expect(screen.queryByRole('button', { name: '下载并还原为原文件' })).toBeNull()
      view.rerender(<FileWorkspace {...workspaceProps} files={[]} path="/Other" />)
      expect(scanSignal?.aborted).toBe(true)
    } finally {
      scan.mockRestore()
      runtime.mockRestore()
    }
  })

  it('clears provisional icons when the package scan fails', async () => {
    const name = 'Video.mp4.parts'
    const folder = { ...selectableFiles[0], name, path: `/${name}`, entryType: 'dir' }
    const runtime = vi.spyOn(koofrService, 'isTauriRuntime').mockReturnValue(true)
    const scan = vi.spyOn(koofrService.koofr, 'scanSplitPackages').mockRejectedValue({ code: 'not_authenticated' })
    try {
      render(<FileWorkspace {...workspaceProps} files={[folder]} />)
      const row = screen.getByRole('button', { name })
      expect(row.querySelector('[data-file-kind="video"]')).toBeTruthy()
      await waitFor(() => expect(row.querySelector('[data-file-kind="folder"]')).toBeTruthy())
      expect(screen.queryByRole('button', { name: '下载并还原为原文件' })).toBeNull()
    } finally {
      scan.mockRestore()
      runtime.mockRestore()
    }
  })

  it('only probes directory rows that reach the viewport', () => {
    const folders: RemoteFile[] = ['/A', '/B', '/C'].map((path) => ({
      ...selectableFiles[0], name: path.slice(1), path, entryType: 'dir',
    }))
    let notify: IntersectionObserverCallback | undefined
    const observer = { observe: vi.fn(), disconnect: vi.fn() }
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { notify = callback }
      observe = observer.observe
      disconnect = observer.disconnect
    })
    const runtime = vi.spyOn(koofrService, 'isTauriRuntime').mockReturnValue(true)
    const scan = vi.spyOn(koofrService.koofr, 'scanSplitPackages').mockImplementation(() => new Promise(() => {}))
    try {
      render(<FileWorkspace {...workspaceProps} files={folders} />)
      expect(observer.observe).toHaveBeenCalledTimes(3)
      expect(scan).not.toHaveBeenCalled()
      const row = screen.getByRole('button', { name: 'B' }).closest('[data-selection-path]')!
      act(() => notify?.([{ target: row, isIntersecting: true } as IntersectionObserverEntry], observer as unknown as IntersectionObserver))
      expect(scan).toHaveBeenCalledOnce()
      expect(scan.mock.calls[0][1]).toEqual([{ path: '/B', modified: 0 }])
    } finally {
      scan.mockRestore()
      runtime.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('shows restore alongside normal folder download only for recognized split packages', async () => {
    const user = userEvent.setup()
    const folder: RemoteFile = { ...selectableFiles[0], name: 'Renamed package', path: '/Renamed package', entryType: 'dir' }
    const ordinary = { ...folder, name: 'Ordinary folder', path: '/Ordinary folder' }
    const splitRestore = { fileName: '原文件.pdf', totalBytes: 8, manifestSha256: 'a'.repeat(64) }
    let confirmParts: (() => void) | undefined
    const runtime = vi.spyOn(koofrService, 'isTauriRuntime').mockReturnValue(true)
    const inspect = vi.spyOn(koofrService.koofr, 'scanSplitPackages')
      .mockImplementation((_mount, _candidates, _signal, onUpdate) => {
        onUpdate({ kind: 'hint', path: folder.path, name: splitRestore.fileName })
        return new Promise<void>((resolve) => {
          confirmParts = () => {
            onUpdate({ kind: 'confirmed', path: folder.path, package: splitRestore })
            resolve()
          }
        })
      })
    const onDownload = vi.fn()
    try {
      const view = render(<FileWorkspace {...workspaceProps} files={[folder, ordinary]} onDownload={onDownload} />)
      const packageName = screen.getByRole('button', { name: folder.name })
      await waitFor(() => expect(packageName.querySelector('[data-file-kind="pdf"]')).toBeTruthy())
      expect(screen.queryByRole('button', { name: '下载并还原为原文件' })).toBeNull()
      await act(async () => { confirmParts?.() })
      const restore = await screen.findByRole('button', { name: '下载并还原为原文件' })
      expect(screen.getByRole('button', { name: ordinary.name }).querySelector('[data-file-kind="folder"]')).toBeTruthy()
      await user.click(restore)
      expect(onDownload).toHaveBeenLastCalledWith({ ...folder, splitRestore })

      await user.click(screen.getByRole('checkbox', { name: `选择 ${folder.name}` }))
      const toolbar = screen.getByRole('group', { name: '所选文件操作' })
      await user.click(within(toolbar).getByRole('button', { name: '下载并还原为原文件' }))
      expect(onDownload).toHaveBeenLastCalledWith({ ...folder, splitRestore })

      fireEvent.contextMenu(screen.getByRole('button', { name: folder.name }))
      await user.click(screen.getByRole('menuitem', { name: '下载并还原为原文件' }))
      expect(onDownload).toHaveBeenLastCalledWith({ ...folder, splitRestore })

      fireEvent.contextMenu(screen.getByRole('button', { name: folder.name }))
      await user.click(screen.getByRole('menuitem', { name: '下载' }))
      expect(onDownload).toHaveBeenLastCalledWith(folder)

      view.rerender(<FileWorkspace {...workspaceProps} path="/Other" files={[]} onDownload={onDownload} />)
      expect(screen.queryByRole('button', { name: '下载并还原为原文件' })).toBeNull()
    } finally {
      inspect.mockRestore()
      runtime.mockRestore()
    }
  })

  it('previews a drag selection and keeps it when the follow-up click reaches the list', async () => {
    const user = userEvent.setup()
    const onDownload = vi.fn()
    render(<FileWorkspace {...workspaceProps} onDownload={onDownload} />)
    const list = mockFileListBounds()
    const frame = list.querySelector<HTMLDivElement>('.file-selection-frame')!

    fireEvent.pointerDown(list, mousePoint(380, 240))
    fireEvent.pointerMove(window, mousePoint(378, 239))
    expect(frame.hidden).toBe(true)
    fireEvent.pointerMove(window, mousePoint(120, 170))
    expect(frame.hidden).toBe(false)
    expect(screen.getByRole('checkbox', { name: '取消选择 b.txt' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.pointerUp(window, { ...mousePoint(120, 170), buttons: 0 })
    fireEvent.click(list, { detail: 1 })
    expect(frame.hidden).toBe(true)

    await user.click(screen.getByRole('button', { name: '下载' }))
    expect(onDownload).toHaveBeenCalledWith(selectableFiles.slice(1))
    await user.click(list)
    expect(screen.queryByRole('group', { name: '所选文件操作' })).toBeNull()
  })

  it('toggles enclosed items with Ctrl and restores the prior selection when Escape cancels the drag', async () => {
    const user = userEvent.setup()
    render(<FileWorkspace {...workspaceProps} />)
    const list = mockFileListBounds()
    await user.click(screen.getByRole('checkbox', { name: '选择 a.txt' }))
    await user.click(screen.getByRole('checkbox', { name: '选择 c.txt' }))

    fireEvent.pointerDown(list, { ...mousePoint(380, 151), ctrlKey: true })
    fireEvent.pointerMove(window, { ...mousePoint(120, 190), ctrlKey: true })
    fireEvent.pointerUp(window, { ...mousePoint(120, 190), buttons: 0 })
    expect(screen.getByRole('checkbox', { name: '选择 a.txt' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: '取消选择 b.txt' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: '取消选择 c.txt' })).toBeTruthy()

    fireEvent.pointerDown(list, mousePoint(380, 240))
    fireEvent.pointerMove(window, mousePoint(120, 140))
    expect(screen.getByRole('checkbox', { name: '取消选择 a.txt' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('checkbox', { name: '选择 a.txt' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: '取消选择 b.txt' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: '取消选择 c.txt' })).toBeTruthy()
  })

  it('scrolls to include rows initially below the viewport when dragging near the bottom', async () => {
    const files = [...selectableFiles, ...['d.txt', 'e.txt', 'f.txt'].map((name) => ({
      ...selectableFiles[0], name, path: `/${name}`,
    }))]
    render(<FileWorkspace {...workspaceProps} files={files} />)
    const list = mockFileListBounds(100, 224)
    fireEvent.pointerDown(list, mousePoint(380, 140))
    fireEvent.pointerMove(window, mousePoint(120, 198))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '取消选择 f.txt' })).toBeTruthy())
    expect(list.scrollTop).toBeGreaterThan(0)
    fireEvent.pointerUp(window, { ...mousePoint(120, 198), buttons: 0 })
    expect(screen.getByRole('checkbox', { name: '取消全选' })).toBeTruthy()
  })

  it('keeps checkbox focus, toggles individual items, and shows partial and full selection in the header', async () => {
    const user = userEvent.setup()
    render(<FileWorkspace {...workspaceProps} />)
    const first = screen.getByRole('checkbox', { name: '选择 a.txt' })
    await user.click(first)
    expect(document.activeElement).toBe(first)
    expect(screen.getByRole('checkbox', { name: '全选当前项目' }).getAttribute('aria-checked')).toBe('mixed')

    await user.click(screen.getByRole('checkbox', { name: '选择 b.txt' }))
    await user.click(first)
    expect(first.getAttribute('aria-checked')).toBe('false')
    const second = screen.getByRole('checkbox', { name: '取消选择 b.txt' })
    second.focus()
    await user.keyboard(' ')
    expect(second.getAttribute('aria-checked')).toBe('false')

    await user.click(screen.getByRole('checkbox', { name: '全选当前项目' }))
    const header = screen.getByRole('checkbox', { name: '取消全选' })
    expect(header.getAttribute('aria-checked')).toBe('true')
    await user.click(header)
    expect(header.getAttribute('aria-checked')).toBe('false')
  })

  it('selects ranges and clears selections with the toolbar, Escape or the list background', async () => {
    const user = userEvent.setup()
    render(<FileWorkspace {...workspaceProps} />)
    await user.click(screen.getByRole('button', { name: 'a.txt' }))
    await user.keyboard('{Shift>}')
    await user.click(screen.getByRole('button', { name: 'c.txt' }))
    await user.keyboard('{/Shift}')
    expect(screen.getByRole('checkbox', { name: '取消全选' })).toBeTruthy()

    await user.keyboard('{Control>}')
    await user.click(screen.getByRole('button', { name: 'b.txt' }))
    await user.keyboard('{/Control}')
    expect(screen.getByRole('checkbox', { name: '选择 b.txt' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('checkbox', { name: '取消选择 a.txt' }).getAttribute('aria-checked')).toBe('true')
    await user.click(screen.getByRole('button', { name: '清除选择' }))
    expect(screen.queryByRole('group', { name: '所选文件操作' })).toBeNull()

    for (const clear of [() => user.keyboard('{Escape}'), () => user.click(screen.getByRole('grid'))]) {
      await user.click(screen.getByRole('checkbox', { name: '选择 a.txt' }))
      await clear()
      expect(screen.getByRole('checkbox', { name: '选择 a.txt' }).getAttribute('aria-checked')).toBe('false')
    }
  })

  it('clears the previous directory selection even when navigating back before selecting another item', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<FileWorkspace {...workspaceProps} />)
    await user.click(screen.getByRole('button', { name: 'a.txt' }))
    rerender(<FileWorkspace {...workspaceProps} path="/Other" files={[]} />)
    rerender(<FileWorkspace {...workspaceProps} />)
    expect(screen.getByRole('checkbox', { name: '选择 a.txt' }).getAttribute('aria-checked')).toBe('false')
  })

  it('downloads a mixed selection from the toolbar and the context menu', async () => {
    const user = userEvent.setup()
    const files: RemoteFile[] = [
      { name: 'Photos', entryType: 'dir', path: '/Photos', modified: 0, size: 0, contentType: '', hash: '' },
      { name: 'notes.txt', entryType: 'file', path: '/notes.txt', modified: 0, size: 3, contentType: 'text/plain', hash: '' },
    ]
    const onDownload = vi.fn()
    render(<FileWorkspace mounts={[]} activeMountId="mount-1" path="/" files={files}
      lastSyncedAt={null} loading={false} error="" {...defaultCallbacks} onDownload={onDownload} />)
    await user.click(screen.getByRole('checkbox', { name: '选择 Photos' }))
    await user.click(screen.getByRole('checkbox', { name: '选择 notes.txt' }))
    await user.click(screen.getByRole('button', { name: '下载' }))
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Photos' }), { clientX: 20, clientY: 30 })
    await user.click(screen.getByRole('menuitem', { name: '下载' }))
    expect(onDownload.mock.calls).toEqual([[files], [files]])
  })

  it('positions the context menu outside the frosted workspace and clamps it to the viewport', async () => {
    const user = userEvent.setup()
    render(
      <div className="app-shell" data-skin="aurora">
        <div className="app-body"><FileWorkspace {...workspaceProps} /></div>
      </div>,
    )

    const workspace = screen.getByRole('main')
    const fileName = screen.getByRole('button', { name: 'a.txt' })
    fileName.focus()
    const menuBounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 232, 320))
    try {
      fireEvent.contextMenu(fileName, { clientX: window.innerWidth - 1, clientY: window.innerHeight - 1 })
      const menu = screen.getByRole('menu')
      expect(menu.parentElement).toBe(workspace.parentElement)
      expect(menu.style.left).toBe(`${window.innerWidth - 232 - 4}px`)
      expect(menu.style.top).toBe(`${window.innerHeight - 320 - 4}px`)
    } finally {
      menuBounds.mockRestore()
    }

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(fileName)

    await user.keyboard('{Shift>}{F10}{/Shift}')
    expect(screen.getByRole('menu').parentElement).toBe(workspace.parentElement)
  })

  it('routes file shortcuts, mouse history and typed paths from the workspace', async () => {
    const user = userEvent.setup()
    const file: RemoteFile = {
      name: 'notes.txt', entryType: 'file', path: '/notes.txt', modified: 0, size: 3, contentType: 'text/plain', hash: '',
    }
    const onHistory = vi.fn()
    const onNavigate = vi.fn()
    const onPreview = vi.fn()
    const clipboard = { stage: vi.fn(), paste: vi.fn(), canPaste: true, cutPaths: new Set<string>() }
    render(<FileWorkspace mounts={[]} activeMountId="mount-1" path="/" files={[file]}
      lastSyncedAt={null} loading={false} error="" {...defaultCallbacks} clipboard={clipboard}
      onHistory={onHistory} onNavigate={onNavigate} onPreview={onPreview} />)
    await user.click(screen.getByRole('button', { name: 'notes.txt' }))
    fireEvent.keyDown(document, { code: 'Space', key: ' ' })
    await user.keyboard('{Control>}x{/Control}{Control>}v{/Control}')
    fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true })
    fireEvent.mouseDown(document, { button: 4 })
    await user.click(screen.getByRole('button', { name: '输入路径' }))
    const address = screen.getByRole('textbox', { name: '文件夹路径' })
    await user.clear(address)
    await user.type(address, '/对应 文件夹/{Enter}')
    expect(onPreview).toHaveBeenCalledWith(file)
    expect(clipboard.stage).toHaveBeenCalledWith([file], 'cut')
    expect(clipboard.paste).toHaveBeenCalledTimes(1)
    expect(onHistory.mock.calls).toEqual([[-1], [1]])
    expect(onNavigate).toHaveBeenCalledWith('/对应 文件夹')
  })

  it('triggers folder creation directly without an extra dropdown step', async () => {
    const user = userEvent.setup()
    const onCreateFolder = vi.fn()
    render(
      <FileWorkspace
        mounts={[]}
        activeMountId="mount-1"
        path="/"
        files={[]}
        loading={false}
        error=""
        lastSyncedAt={null}
        {...defaultCallbacks}
        onCreateFolder={onCreateFolder}
      />,
    )
    await user.click(screen.getByRole('button', { name: '新建文件夹' }))

    expect(onCreateFolder).toHaveBeenCalledTimes(1)
  })

  it('renders a distinct visual glyph for every supported file kind', () => {
    // Given
    const files = [
      { name: 'Projects', entryType: 'dir', contentType: '', path: '/Projects' },
      { name: 'budget.xlsx', entryType: 'file', contentType: 'application/vnd.ms-excel', path: '/budget.xlsx' },
      { name: 'brief.pdf', entryType: 'file', contentType: 'application/pdf', path: '/brief.pdf' },
      { name: 'notes.docx', entryType: 'file', contentType: 'application/msword', path: '/notes.docx' },
      { name: 'deck.pptx', entryType: 'file', contentType: 'application/vnd.ms-powerpoint', path: '/deck.pptx' },
      { name: 'cover.png', entryType: 'file', contentType: 'image/png', path: '/cover.png' },
      { name: 'clip.mp4', entryType: 'file', contentType: 'video/mp4', path: '/clip.mp4' },
      { name: 'track.mp3', entryType: 'file', contentType: 'audio/mpeg', path: '/track.mp3' },
      { name: 'source.zip', entryType: 'file', contentType: 'application/zip', path: '/source.zip' },
      { name: 'setup.exe', entryType: 'file', contentType: 'application/octet-stream', path: '/setup.exe' },
      { name: 'app.tsx', entryType: 'file', contentType: 'application/octet-stream', path: '/app.tsx' },
      { name: 'readme.md', entryType: 'file', contentType: 'text/markdown', path: '/readme.md' },
      { name: 'Inter.ttf', entryType: 'file', contentType: 'font/ttf', path: '/Inter.ttf' },
      { name: 'novel.epub', entryType: 'file', contentType: 'application/epub+zip', path: '/novel.epub' },
      { name: 'ubuntu.iso', entryType: 'file', contentType: 'application/octet-stream', path: '/ubuntu.iso' },
      { name: 'store.sqlite', entryType: 'file', contentType: 'application/octet-stream', path: '/store.sqlite' },
      { name: 'archive.bin', entryType: 'file', contentType: 'application/octet-stream', path: '/archive.bin' },
    ].map((file) => ({ ...file, modified: 0, size: 0, hash: '' })) satisfies RemoteFile[]

    // When
    const { container } = render(
      <FileWorkspace
        mounts={[]}
        activeMountId="mount-1"
        path="/"
        files={files}
        loading={false}
        error=""
        lastSyncedAt={null}
        {...defaultCallbacks}
      />,
    )

    // Then
    expect(new Set([...container.querySelectorAll('[data-file-kind]')].map((node) => node.getAttribute('data-file-kind'))))
      .toEqual(new Set([
        'folder', 'file', 'xlsx', 'image', 'pdf', 'docx', 'pptx', 'video', 'audio',
        'archive', 'executable', 'code', 'text', 'font', 'ebook', 'disk', 'database',
      ]))
  })

  it('shares the selected file instead of asking for a path', async () => {
    const user = userEvent.setup()
    const file: RemoteFile = {
      name: 'report.pdf',
      entryType: 'file',
      modified: 0,
      size: 10,
      contentType: 'application/pdf',
      hash: '',
      path: '/Documents/report.pdf',
    }
    const onShare = vi.fn()
    render(
      <FileWorkspace
        mounts={[]}
        activeMountId="mount-1"
        path="/Documents"
        files={[file]}
        loading={false}
        error=""
        lastSyncedAt={null}
        {...defaultCallbacks}
        onShare={onShare}
      />,
    )

    await user.click(screen.getByRole('checkbox', { name: '选择 report.pdf' }))
    await user.click(screen.getByRole('button', { name: '分享' }))

    expect(onShare).toHaveBeenCalledWith(file)
  })

  it('lets the user choose a compatible or resumable upload mode', async () => {
    // Given
    const user = userEvent.setup()
    const onUpload = vi.fn()
    render(
      <FileWorkspace
        mounts={[]}
        activeMountId="mount-1"
        path="/Videos"
        files={[]}
        loading={false}
        error=""
        lastSyncedAt={null}
        {...defaultCallbacks}
        onUpload={onUpload}
      />,
    )

    // When
    await user.click(screen.getByRole('button', { name: '选择上传方式' }))
    await user.click(screen.getByRole('menuitem', { name: /分卷上传大文件/ }))

    // Then
    expect(onUpload).toHaveBeenCalledWith('split')
  })

  it('previews supported files on double click and keeps download for unsupported files', async () => {
    const user = userEvent.setup()
    const previewable: RemoteFile = {
      name: 'report.pdf',
      entryType: 'file',
      modified: 0,
      size: 100,
      contentType: 'application/pdf',
      hash: '',
      path: '/report.pdf',
    }
    const unsupported: RemoteFile = {
      ...previewable,
      name: 'report.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      path: '/report.docx',
    }
    const onPreview = vi.fn()
    const onDownload = vi.fn()
    render(
      <FileWorkspace
        mounts={[]}
        activeMountId="mount-1"
        path="/"
        files={[previewable, unsupported]}
        loading={false}
        error=""
        lastSyncedAt={null}
        {...defaultCallbacks}
        onPreview={onPreview}
        onDownload={onDownload}
      />,
    )

    await user.dblClick(screen.getByRole('button', { name: 'report.pdf' }))
    await user.dblClick(screen.getByRole('button', { name: 'report.docx' }))

    expect(onPreview).toHaveBeenCalledWith(previewable)
    expect(onDownload).toHaveBeenCalledWith(unsupported)
    expect(screen.getByRole('button', { name: '预览 report.pdf' })).not.toBeNull()
    expect(screen.getByRole('button', { name: '下载 report.pdf' })).not.toBeNull()
  })

  it('opens folder names on single click or Enter and supports modified clicks for selection', async () => {
    const user = userEvent.setup()
    const folder: RemoteFile = {
      name: 'Docs',
      entryType: 'dir',
      modified: 100,
      size: 0,
      contentType: '',
      hash: '',
      path: '/Docs',
    }
    const small: RemoteFile = {
      name: 'a.txt',
      entryType: 'file',
      modified: 100,
      size: 10,
      contentType: 'text/plain',
      hash: '',
      path: '/a.txt',
    }
    const large: RemoteFile = {
      name: 'b.txt',
      entryType: 'file',
      modified: 200,
      size: 5000,
      contentType: 'text/plain',
      hash: '',
      path: '/b.txt',
    }
    const onNavigate = vi.fn()
    const onCopy = vi.fn()
    render(
      <FileWorkspace
        mounts={[]}
        activeMountId="mount-1"
        path="/"
        files={[small, large, folder]}
        loading={false}
        error=""
        lastSyncedAt={null}
        {...defaultCallbacks}
        onNavigate={onNavigate}
        onCopy={onCopy}
      />,
    )

    await user.click(screen.getByRole('checkbox', { name: '选择 Docs' }))
    expect(onNavigate).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '复制' }))
    expect(onCopy).toHaveBeenCalledWith([folder])

    const folderName = screen.getByRole('button', { name: 'Docs' })
    await user.click(screen.getByRole('button', { name: '清除选择' }))
    await user.keyboard('{Control>}')
    await user.click(folderName)
    await user.keyboard('{/Control}')
    expect(onNavigate).not.toHaveBeenCalled()
    expect(screen.getByRole('checkbox', { name: '取消选择 Docs' }).getAttribute('aria-checked')).toBe('true')
    await user.click(folderName)
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('/Docs')
    await user.keyboard('{Enter}')
    expect(onNavigate).toHaveBeenCalledTimes(2)
    expect(onNavigate).toHaveBeenLastCalledWith('/Docs')

    await user.click(screen.getByRole('button', { name: '大小' }))
    const rows = screen.getAllByRole('row').slice(1)
    expect(rows[0].textContent).toContain('Docs')
    expect(rows[1].textContent).toContain('b.txt')
    expect(rows[2].textContent).toContain('a.txt')
  })

  it('supports extended file management, refresh, and arrow-key navigation shortcuts', async () => {
    const user = userEvent.setup()
    const folder: RemoteFile = {
      name: 'Docs', entryType: 'dir', modified: 0, size: 0, contentType: '', hash: '', path: '/Work/Docs',
    }
    const alpha: RemoteFile = {
      name: 'alpha.txt', entryType: 'file', modified: 0, size: 10, contentType: 'text/plain', hash: '', path: '/Work/alpha.txt',
    }
    const beta: RemoteFile = {
      name: 'beta.txt', entryType: 'file', modified: 0, size: 20, contentType: 'text/plain', hash: '', path: '/Work/beta.txt',
    }
    const onNavigate = vi.fn()
    const onCreateFolder = vi.fn()
    const onUpload = vi.fn()
    const onDownload = vi.fn()
    const onRefresh = vi.fn()
    const onPreview = vi.fn()

    render(
      <FileWorkspace
        mounts={[{ id: 'mount-1', name: 'Koofr', mountType: 'device', spaceTotal: 1000, spaceUsed: 100, online: true, isPrimary: true, isShared: false }]}
        activeMountId="mount-1"
        path="/Work"
        files={[alpha, beta, folder]}
        loading={false}
        error=""
        lastSyncedAt={null}
        {...defaultCallbacks}
        onNavigate={onNavigate}
        onCreateFolder={onCreateFolder}
        onUpload={onUpload}
        onDownload={onDownload}
        onRefresh={onRefresh}
        onPreview={onPreview}
      />,
    )

    fireEvent.keyDown(document, { key: 'ArrowDown' })
    expect(screen.getByRole('checkbox', { name: '取消选择 Docs' }).getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Docs' }))

    fireEvent.keyDown(document, { key: 'End' })
    expect(screen.getByRole('checkbox', { name: '取消选择 beta.txt' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.keyDown(document, { key: 'ArrowUp', shiftKey: true })
    expect(screen.getByRole('checkbox', { name: '取消选择 alpha.txt' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('checkbox', { name: '取消选择 beta.txt' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.keyDown(document, { key: 'd', ctrlKey: true })
    expect(onDownload).toHaveBeenCalledWith([alpha, beta])

    fireEvent.keyDown(document, { key: 'Home' })
    expect(screen.getByRole('checkbox', { name: '取消选择 Docs' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Docs' }), { key: 'Enter' })
    expect(onNavigate).toHaveBeenCalledWith('/Work/Docs')

    fireEvent.keyDown(document, { key: 'ArrowDown' })
    fireEvent.keyDown(document, { key: 'Enter', altKey: true })
    const propertiesDialog = screen.getByRole('dialog', { name: '属性' })
    expect(propertiesDialog).not.toBeNull()
    await user.click(propertiesDialog.querySelector<HTMLButtonElement>('.modal__close')!)

    fireEvent.keyDown(document, { key: 'n', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(document, { key: 'u', ctrlKey: true })
    fireEvent.keyDown(document, { key: 'u', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(document, { key: 'F5' })
    fireEvent.keyDown(document, { key: 'r', ctrlKey: true })
    fireEvent.keyDown(document, { key: 'ArrowUp', altKey: true })

    expect(onCreateFolder).toHaveBeenCalledOnce()
    expect(onUpload.mock.calls).toEqual([['compatible'], ['folder']])
    expect(onRefresh).toHaveBeenCalledTimes(2)
    expect(onNavigate).toHaveBeenCalledWith('/')

    fireEvent.contextMenu(screen.getByRole('button', { name: 'alpha.txt' }), { clientX: 20, clientY: 30 })
    const renameItem = screen.getByRole('menuitem', { name: '重命名' })
    expect(renameItem.querySelector('.file-context-menu__shortcut')?.textContent).toBe('F2')
  })
})
