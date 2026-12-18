import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { FolderSplitDownloadDialog } from './FolderSplitDownloadDialog'

it.each([
  ['下载并还原为原文件', 'restore'],
  ['按分卷包下载', 'keep'],
])('keeps the folder download choice %s distinct', async (name, choice) => {
  const onReply = vi.fn()
  render(<FolderSplitDownloadDialog offer={{ folderName: '示例目录', requestId: 'example', packageCount: 1 }}
    busy={false} onReply={onReply} />)
  await userEvent.setup().click(screen.getByRole('button', { name }))
  expect(onReply).toHaveBeenCalledWith('example', choice)
})
