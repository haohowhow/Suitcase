import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { LocatedFile } from '../../types/backend'
import { CloudSearchDialog } from './CloudSearchDialog'

const searchFiles = vi.hoisted(() => vi.fn())
vi.mock('../../services/koofr', () => ({
  koofr: { searchFiles },
  commandErrorMessage: (_error: unknown, fallback: string) => fallback,
}))

function result(name: string, changes: Partial<LocatedFile> = {}): LocatedFile {
  return {
    name,
    mountId: 'mount-2',
    mountName: 'Drive',
    path: `/Shared/${name}`,
    size: 2 * 1024 ** 2,
    entryType: 'file',
    modified: Math.floor(new Date(2026, 10, 30, 12).getTime() / 1000),
    contentType: 'application/pdf',
    hash: '',
    shareDirection: null,
    ...changes,
  }
}

it('finds matching results on a later cloud page and acts on the matching mount', async () => {
  const user = userEvent.setup()
  const file = result('report.pdf')
  searchFiles
    .mockResolvedValueOnce({ files: [
      result('small.pdf', { size: 50 }),
      result('older.pdf', { modified: 1_700_000_000 }),
    ], nextOffset: 100 })
    .mockResolvedValueOnce({ files: [file, result('notes.txt', { contentType: 'text/plain' })], nextOffset: null })
  const onLocate = vi.fn()
  const onPreview = vi.fn()
  const onDownload = vi.fn()
  render(<CloudSearchDialog mounts={[]} currentMountId="mount-1" currentPath="/Current"
    onClose={vi.fn()} onLocate={onLocate} onPreview={onPreview} onDownload={onDownload} />)
  await user.type(screen.getByRole('searchbox'), 'report')
  await user.selectOptions(screen.getByLabelText('文件类型'), 'pdf')
  await user.type(screen.getByLabelText('最小大小（MiB）'), '1')
  await user.type(screen.getByLabelText('修改日期从'), '2026-11-30')
  await user.click(screen.getByRole('button', { name: '搜索' }))
  await screen.findByText(file.name)
  expect(searchFiles.mock.calls).toEqual([['report', null, null, 0], ['report', null, null, 100]])
  expect(screen.queryByText('notes.txt')).toBeNull()
  await user.click(screen.getByRole('button', { name: '预览 report.pdf' }))
  await user.click(screen.getByRole('button', { name: '下载 report.pdf' }))
  await user.click(screen.getByRole('button', { name: '定位 report.pdf 所在文件夹' }))
  expect(onPreview).toHaveBeenCalledWith(file)
  expect(onDownload).toHaveBeenCalledWith(file)
  expect(onLocate).toHaveBeenCalledWith(file)
})
