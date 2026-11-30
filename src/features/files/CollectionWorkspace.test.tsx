import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { LocatedFile } from '../../types/backend'
import { CollectionWorkspace } from './CollectionWorkspace'

const file: LocatedFile = {
  name: 'shared.png',
  entryType: 'file',
  modified: 0,
  size: 12,
  contentType: 'image/png',
  hash: '',
  path: '/Shared/shared.png',
  mountId: 'mount-shared',
  mountName: 'Koofr',
  shareDirection: 'received',
}

describe('CollectionWorkspace preview behavior', () => {
  it('previews recent and shared files without changing trash behavior', async () => {
    const user = userEvent.setup()
    const onPreview = vi.fn()
    render(
      <CollectionWorkspace
        view="已共享"
        files={[file]}
        trash={[]}
        retentionDays={30}
        loading={false}
        error=""
        diagnostic=""
        lastSyncedAt={null}
        busy={false}
        onRefresh={vi.fn()}
        onOpenLocation={vi.fn()}
        onDownload={vi.fn()}
        onPreview={onPreview}
        onRestore={vi.fn()}
        onRestoreAll={vi.fn()}
        onEmptyTrash={vi.fn()}
      />,
    )

    await user.dblClick(screen.getByRole('button', { name: 'shared.png' }))

    expect(onPreview).toHaveBeenCalledWith(file)
    expect(screen.getByRole('button', { name: '预览 shared.png' })).not.toBeNull()
  })

  it('supports filter focus, refresh, arrow navigation, preview and download shortcuts without triggering them in Trash', async () => {
    const user = userEvent.setup()
    const onRefresh = vi.fn()
    const onPreview = vi.fn()
    const onDownload = vi.fn()
    const props = {
      files: [file],
      trash: [{
        name: 'deleted.png',
        size: 12,
        contentType: 'image/png',
        deleted: '1000',
        path: '/deleted.png',
        mountId: 'mount-1',
        mountName: 'Koofr',
        versionId: 'v-1',
      }],
      retentionDays: 30,
      loading: false,
      error: '',
      diagnostic: '',
      lastSyncedAt: null,
      busy: false,
      onRefresh,
      onOpenLocation: vi.fn(),
      onDownload,
      onPreview,
      onRestore: vi.fn(),
      onRestoreAll: vi.fn(),
      onEmptyTrash: vi.fn(),
    }
    const rendered = render(<CollectionWorkspace view="最近的文件" {...props} />)

    fireEvent.keyDown(document, { key: 'f', ctrlKey: true })
    const filter = screen.getByRole<HTMLInputElement>('searchbox', { name: '筛选最近的文件' })
    expect(document.activeElement).toBe(filter)

    await user.type(filter, 'shared')
    fireEvent.keyDown(filter, { key: 'Escape' })
    expect(filter.value).toBe('')
    fireEvent.keyDown(filter, { key: 'Escape' })
    expect(document.activeElement).not.toBe(filter)

    fireEvent.keyDown(document, { key: 'F5' })
    expect(onRefresh).toHaveBeenCalledOnce()

    fireEvent.keyDown(document, { key: 'ArrowDown' })
    expect(screen.getByRole('checkbox', { name: '取消选择 shared.png' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(document, { code: 'Space', key: ' ' })
    fireEvent.keyDown(document, { key: 'd', ctrlKey: true })
    expect(onPreview).toHaveBeenCalledWith(file)
    expect(onDownload).toHaveBeenCalledWith(file)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('checkbox', { name: '选择 shared.png' }).getAttribute('aria-checked')).toBe('false')
    fireEvent.keyDown(document, { key: 'a', ctrlKey: true })
    expect(screen.getByRole('checkbox', { name: '取消选择 shared.png' }).getAttribute('aria-checked')).toBe('true')

    rendered.rerender(<CollectionWorkspace view="回收站" {...props} />)
    fireEvent.keyDown(document, { key: 'ArrowDown' })
    fireEvent.keyDown(document, { code: 'Space', key: ' ' })
    fireEvent.keyDown(document, { key: 'd', ctrlKey: true })
    expect(onPreview).toHaveBeenCalledTimes(1)
    expect(onDownload).toHaveBeenCalledTimes(1)
  })
})
