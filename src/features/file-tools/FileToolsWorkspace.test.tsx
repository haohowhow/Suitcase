import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useFileToolsManager } from '../../hooks/useFileToolsManager'
import type { KoofrMount } from '../../types/backend'
import type {
  BatchRenameListing,
  FileToolsEntry,
  FileToolsInsightsPage,
  FileToolsInsightsSummary,
  FileToolsProgress,
  FileToolsResults,
} from '../../types/fileTools'
import { EMPTY_INSIGHTS_SUMMARY } from './fileToolsHelpers'
import { FileToolsWorkspace } from './FileToolsWorkspace'

const api = vi.hoisted(() => ({
  fileToolsMounts: vi.fn(),
  beginFileTools: vi.fn(),
  scanFileTools: vi.fn(),
  fileToolsUsage: vi.fn(),
  fileToolsInsightsFiles: vi.fn(),
  verifyFileTools: vi.fn(),
  cancelFileToolsVerification: vi.fn(),
  removeFileToolsEntry: vi.fn(),
  removeFileToolsFile: vi.fn(),
  closeFileTools: vi.fn(),
  fileToolsRenameList: vi.fn(),
  executeFileToolsBatchRename: vi.fn(),
  cancelFileToolsBatchRename: vi.fn(),
}))

vi.mock('../../services/koofr', () => ({
  koofr: api,
  commandErrorMessage: (_error: unknown, fallback: string) => fallback,
  isCommandErrorCode: () => false,
}))

const baseMounts = [
  { id: 'main', name: 'Koofr', online: true, primary: true },
  { id: 'external', name: 'Dropbox', online: true, primary: false },
]

const workspaceMounts: KoofrMount[] = [
  {
    id: 'main',
    name: 'Koofr',
    mountType: 'device',
    online: true,
    isPrimary: true,
    isShared: false,
    spaceTotal: 10_000,
    spaceUsed: 2_500,
  },
  {
    id: 'external',
    name: 'Dropbox',
    mountType: 'import',
    online: true,
    isPrimary: false,
    isShared: false,
    spaceTotal: 0,
    spaceUsed: 0,
  },
]

function makeEntry(overrides: Partial<FileToolsEntry> = {}): FileToolsEntry {
  return {
    id: { scope: 0, entry: 1 },
    path: '/report.txt',
    size: 1024,
    files: 1,
    directory: false,
    canBrowse: false,
    complete: true,
    removable: false,
    modified: 1_700_000_000_000,
    category: 'document',
    ...overrides,
  }
}

function makeInsights(overrides: Partial<FileToolsInsightsSummary> = {}): FileToolsInsightsSummary {
  return {
    ...EMPTY_INSIGHTS_SUMMARY,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  api.closeFileTools.mockResolvedValue(undefined)
  api.cancelFileToolsVerification.mockResolvedValue(undefined)
  api.cancelFileToolsBatchRename.mockResolvedValue(undefined)
  api.fileToolsInsightsFiles.mockResolvedValue({
    totalCount: 0,
    totalBytes: 0,
    items: [],
    hasMore: false,
  })
})

describe('FileToolsWorkspace', () => {
  it('shows the read estimate before requesting contents for a selected candidate group', async () => {
    const user = userEvent.setup()
    const file = makeEntry()
    const results: FileToolsResults = {
      cachedFolders: 0,
      mounts: baseMounts,
      roots: [
        makeEntry({ id: { scope: 0, entry: 0 }, path: '/', size: 1024, files: 1, directory: true, canBrowse: true, category: null }),
        makeEntry({ id: { scope: 1, entry: 0 }, path: '/', size: 1024, files: 1, directory: true, canBrowse: true, category: null }),
      ],
      emptyFolders: [],
      duplicates: [],
      candidates: [{
        size: 1024,
        estimatedBytes: 2048,
        failedEntries: 0,
        entries: [file, { ...file, id: { scope: 1, entry: 1 } }],
      }],
      insights: makeInsights(),
    }
    api.fileToolsMounts.mockResolvedValue({ mounts: baseMounts, sharedUnavailable: false })
    api.beginFileTools.mockResolvedValue('scan-id')
    api.scanFileTools.mockResolvedValue(results)
    api.verifyFileTools.mockResolvedValue({ ...results, candidates: [] })

    render(<FileToolsWorkspace initialTool="duplicates" currentMountId="main" currentPath="/" onRemoteChange={vi.fn()} />)
    await screen.findByRole('checkbox', { name: 'Dropbox' })
    await user.click(screen.getByRole('button', { name: '开始扫描' }))

    const candidateSection = await screen.findByRole('region', { name: '待核验的候选文件' })
    expect(within(candidateSection).getByText('预计需读取')).toBeTruthy()
    expect(within(candidateSection).getByText(/2\.00 KB/)).toBeTruthy()
    expect(api.verifyFileTools).not.toHaveBeenCalled()

    expect(within(candidateSection).queryByText('Dropbox')).toBeNull()
    await user.click(within(candidateSection).getByRole('button', { name: '查看候选文件' }))
    expect(within(candidateSection).getByText('Koofr')).toBeTruthy()
    expect(within(candidateSection).getByText('Dropbox')).toBeTruthy()

    await user.click(within(candidateSection).getByRole('button', { name: '核验这组' }))
    expect(api.verifyFileTools).toHaveBeenCalledExactlyOnceWith('scan-id', 1024, expect.any(Function))
    expect(await screen.findByText('没有发现重复文件')).toBeTruthy()
  })

  it('configures scan scope before scanning and lets the user reopen the scope modal from the topbar', async () => {
    const user = userEvent.setup()
    const emptyDir = makeEntry({
      id: { scope: 0, entry: 2 },
      path: '/Archive/Unused',
      size: 0,
      files: 0,
      directory: true,
      removable: true,
      category: null,
    })
    const results: FileToolsResults = {
      cachedFolders: 4,
      mounts: [baseMounts[0]],
      roots: [
        makeEntry({ id: { scope: 0, entry: 0 }, path: '/Photos', size: 4096, files: 2, directory: true, canBrowse: true, category: null }),
      ],
      emptyFolders: [emptyDir],
      duplicates: [],
      candidates: [],
      insights: makeInsights(),
    }
    api.fileToolsMounts.mockResolvedValue({ mounts: [baseMounts[0]], sharedUnavailable: false })
    api.beginFileTools.mockResolvedValue('scan-empty')
    api.scanFileTools.mockResolvedValue(results)

    render(<FileToolsWorkspace initialTool="empty" currentMountId="main" currentPath="/Photos" onRemoteChange={vi.fn()} />)
    await screen.findByRole('checkbox', { name: 'Koofr' })

    expect(screen.getByRole('region', { name: '扫描范围' })).toBeTruthy()
    await user.click(screen.getByRole('checkbox', { name: /仅扫描当前文件夹/ }))
    await user.click(screen.getByRole('button', { name: '开始扫描' }))

    expect(api.scanFileTools).toHaveBeenCalledWith(
      'scan-empty',
      [{ mountId: 'main', path: '/Photos' }],
      expect.any(Function),
      false,
    )
    expect(await screen.findByText('Unused')).toBeTruthy()
    expect(screen.getByText('/Archive')).toBeTruthy()

    // Reopen scan scope via topbar scope button and rescan from the modal.
    await user.click(screen.getByRole('button', { name: '调整扫描范围' }))
    const modal = await screen.findByRole('dialog')
    expect(within(modal).getByText('上次扫描已复用 4 个缓存文件夹。')).toBeTruthy()
    await user.click(within(modal).getByRole('button', { name: '重新扫描' }))
    expect(api.scanFileTools).toHaveBeenCalledTimes(2)
  })

  it('supports inline keep-copy selection and confirmed deletion for duplicate files', async () => {
    const user = userEvent.setup()
    const onRemoteChange = vi.fn()
    const copyA = makeEntry({
      id: { scope: 0, entry: 1 },
      path: '/Docs/budget.xlsx',
      size: 5120,
      removable: true,
    })
    const copyB = makeEntry({
      id: { scope: 0, entry: 2 },
      path: '/Backup/budget.xlsx',
      size: 5120,
      removable: true,
    })
    const results: FileToolsResults = {
      cachedFolders: 0,
      mounts: [baseMounts[0]],
      roots: [
        makeEntry({ id: { scope: 0, entry: 0 }, path: '/', size: 10240, files: 2, directory: true, canBrowse: true, category: null }),
      ],
      emptyFolders: [],
      duplicates: [[copyA, copyB]],
      candidates: [],
      insights: makeInsights(),
    }
    api.fileToolsMounts.mockResolvedValue({ mounts: [baseMounts[0]], sharedUnavailable: false })
    api.beginFileTools.mockResolvedValue('scan-dup')
    api.scanFileTools.mockResolvedValue(results)
    api.removeFileToolsEntry.mockResolvedValue({ ...results, duplicates: [] })

    render(<FileToolsWorkspace initialTool="duplicates" currentMountId="main" currentPath="/" onRemoteChange={onRemoteChange} />)
    await screen.findByRole('checkbox', { name: 'Koofr' })
    await user.click(screen.getByRole('button', { name: '开始扫描' }))

    expect(await screen.findByText('请选择要保留的副本')).toBeTruthy()
    const keepRadios = screen.getAllByRole('radio')
    expect(keepRadios).toHaveLength(2)
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull()

    await user.click(keepRadios[0])
    expect(screen.getByText('已选定保留副本')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '删除' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/\/Backup\/budget\.xlsx/)).toBeTruthy()
    expect(within(dialog).getByText(/\/Docs\/budget\.xlsx/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: '删除' }))

    expect(api.removeFileToolsEntry).toHaveBeenCalledExactlyOnceWith('scan-dup', copyB.id, copyA.id)
    expect(onRemoteChange).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('已删除选中的项目。')).toBeTruthy()
  })

  it('drills down into space usage folders and navigates to My files when requested', async () => {
    const user = userEvent.setup()
    const onOpenLocation = vi.fn()
    const root = makeEntry({
      id: { scope: 0, entry: 0 },
      path: '/',
      size: 8192,
      files: 3,
      directory: true,
      canBrowse: true,
      category: null,
    })
    const folder = makeEntry({
      id: { scope: 0, entry: 1 },
      path: '/Videos',
      size: 6144,
      files: 2,
      directory: true,
      canBrowse: true,
      category: null,
    })
    const results: FileToolsResults = {
      cachedFolders: 0,
      mounts: [baseMounts[0]],
      roots: [root],
      emptyFolders: [],
      duplicates: [],
      candidates: [],
      insights: makeInsights(),
    }
    api.fileToolsMounts.mockResolvedValue({ mounts: [baseMounts[0]], sharedUnavailable: false })
    api.beginFileTools.mockResolvedValue('scan-usage')
    api.scanFileTools.mockResolvedValue(results)
    api.fileToolsUsage.mockResolvedValue([folder])

    render(
      <FileToolsWorkspace
        currentMountId="main"
        currentPath="/"
        onRemoteChange={vi.fn()}
        workspaceMounts={workspaceMounts}
        onOpenLocation={onOpenLocation}
      />,
    )
    await screen.findByRole('checkbox', { name: 'Koofr' })
    await user.click(screen.getByRole('button', { name: '开始扫描' }))

    await user.click(await screen.findByRole('button', { name: '查看目录' }))
    expect(api.fileToolsUsage).toHaveBeenCalledExactlyOnceWith('scan-usage', root.id)
    expect(await screen.findByText('Videos')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '打开 Videos 所在位置' }))
    expect(onOpenLocation).toHaveBeenCalledExactlyOnceWith('main', '/Videos', true)
  })

  it('displays storage insights (large files, type breakdown drill-down, cold data, and single-file deletion)', async () => {
    const user = userEvent.setup()
    const onRemoteChange = vi.fn()
    const hugeVideo = makeEntry({
      id: { scope: 0, entry: 1 },
      path: '/Movies/4k-trip.mp4',
      size: 524_288_000,
      removable: true,
      modified: Date.now() - 400 * 86_400_000,
      category: 'video',
    })
    const coldDoc = makeEntry({
      id: { scope: 0, entry: 2 },
      path: '/Archive/old-spec.pdf',
      size: 2_097_152,
      removable: true,
      modified: Date.now() - 250 * 86_400_000,
      category: 'document',
    })
    const results: FileToolsResults = {
      cachedFolders: 0,
      mounts: [baseMounts[0]],
      roots: [
        makeEntry({ id: { scope: 0, entry: 0 }, path: '/', size: 526_385_152, files: 2, directory: true, canBrowse: true, category: null }),
      ],
      emptyFolders: [],
      duplicates: [],
      candidates: [],
      insights: makeInsights({
        largestFile: hugeVideo,
        largeFiles100mCount: 1,
        largeFiles100mBytes: hugeVideo.size,
        cold180dCount: 2,
        cold180dBytes: hugeVideo.size + coldDoc.size,
        cold365dCount: 1,
        cold365dBytes: hugeVideo.size,
        typeBreakdown: [
          { category: 'video', files: 1, bytes: hugeVideo.size, topExtensions: [{ extension: 'mp4', files: 1, bytes: hugeVideo.size }] },
          { category: 'document', files: 1, bytes: coldDoc.size, topExtensions: [{ extension: 'pdf', files: 1, bytes: coldDoc.size }] },
        ],
      }),
    }
    api.fileToolsMounts.mockResolvedValue({ mounts: [baseMounts[0]], sharedUnavailable: false })
    api.beginFileTools.mockResolvedValue('scan-insights')
    api.scanFileTools.mockResolvedValue(results)
    api.fileToolsInsightsFiles.mockImplementation(async (_id, query) => {
      if (query.mode === 'cold') {
        return { totalCount: 1, totalBytes: coldDoc.size, items: [coldDoc], hasMore: false }
      }
      if (query.category === 'video') {
        return { totalCount: 1, totalBytes: hugeVideo.size, items: [hugeVideo], hasMore: false }
      }
      return { totalCount: 2, totalBytes: hugeVideo.size + coldDoc.size, items: [hugeVideo, coldDoc], hasMore: false }
    })
    api.removeFileToolsFile.mockResolvedValue({
      ...results,
      insights: makeInsights(),
    })

    render(<FileToolsWorkspace initialTool="insights" currentMountId="main" currentPath="/" onRemoteChange={onRemoteChange} />)
    await screen.findByRole('checkbox', { name: 'Koofr' })
    await user.click(screen.getByRole('button', { name: '开始扫描' }))

    expect(await screen.findByText('4k-trip.mp4')).toBeTruthy()
    expect(screen.getByText('old-spec.pdf')).toBeTruthy()

    // Switch to File Type Distribution via topbar tab and drill down into Video category.
    await user.click(screen.getByRole('tab', { name: '文件类型' }))
    expect(await screen.findByText('.mp4')).toBeTruthy()
    const viewButtons = screen.getAllByRole('button', { name: '查看文件' })
    await user.click(viewButtons[0])
    expect(await screen.findByText('类型：视频')).toBeTruthy()

    // Switch to Cold Data via topbar tab, verify threshold query, and delete a single cold file.
    await user.click(screen.getByRole('tab', { name: /冷数据/ }))
    expect(await screen.findByText('old-spec.pdf')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '1 年' }))
    expect(api.fileToolsInsightsFiles).toHaveBeenLastCalledWith(
      'scan-insights',
      expect.objectContaining({ mode: 'cold', olderThanDays: 365 }),
    )

    await user.click(screen.getByRole('button', { name: '删除' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/\/Archive\/old-spec\.pdf/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: '删除' }))

    expect(api.removeFileToolsFile).toHaveBeenCalledExactlyOnceWith('scan-insights', coldDoc.id)
    expect(onRemoteChange).toHaveBeenCalledTimes(1)
  })

  it('renders pre-populated insights immediately under StrictMode without querying until filters change', async () => {
    const user = userEvent.setup()
    const hugeIso = makeEntry({
      id: { scope: 0, entry: 1 },
      path: '/Misc/distro.iso',
      size: 5_570_000_000,
      removable: true,
      modified: Date.now() - 210 * 86_400_000,
      category: 'disk',
    })
    const results: FileToolsResults = {
      cachedFolders: 1,
      mounts: [baseMounts[0]],
      roots: [
        makeEntry({ id: { scope: 0, entry: 0 }, path: '/', size: hugeIso.size, files: 1, directory: true, canBrowse: true, category: null }),
      ],
      emptyFolders: [],
      duplicates: [],
      candidates: [],
      insights: makeInsights({
        largestFile: hugeIso,
        largeFiles100mCount: 1,
        largeFiles100mBytes: hugeIso.size,
        cold180dCount: 1,
        cold180dBytes: hugeIso.size,
        initialLargest: { totalCount: 1, totalBytes: hugeIso.size, items: [hugeIso], hasMore: false },
        initialCold: { totalCount: 1, totalBytes: hugeIso.size, items: [hugeIso], hasMore: false },
      }),
    }
    api.fileToolsMounts.mockResolvedValue({ mounts: [baseMounts[0]], sharedUnavailable: false })
    api.beginFileTools.mockResolvedValue('scan-instant')
    api.scanFileTools.mockResolvedValue(results)

    render(
      <StrictMode>
        <FileToolsWorkspace initialTool="insights" currentMountId="main" currentPath="/" onRemoteChange={vi.fn()} />
      </StrictMode>,
    )
    await screen.findByRole('checkbox', { name: 'Koofr' })
    await user.click(screen.getByRole('button', { name: '开始扫描' }))

    expect(await screen.findByText('distro.iso')).toBeTruthy()
    expect(api.fileToolsInsightsFiles).not.toHaveBeenCalled()

    await user.click(screen.getByRole('tab', { name: /冷数据/ }))
    expect(await screen.findByText('个文件 ·')).toBeTruthy()
    expect(screen.getByText('distro.iso')).toBeTruthy()
    expect(api.fileToolsInsightsFiles).not.toHaveBeenCalled()

    // Changing a filter triggers the IPC query and clears any prior inline error cleanly on retry.
    api.fileToolsInsightsFiles
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce({ totalCount: 1, totalBytes: hugeIso.size, items: [hugeIso], hasMore: false })

    await user.click(screen.getByRole('button', { name: '90 天' }))
    expect(await screen.findByRole('button', { name: '重试' })).toBeTruthy()
    // Should be scoped inline inside StorageInsightsView, not duplicated as a top global notice.
    expect(screen.queryByText('目标已存在或操作正在进行。')).toBeNull()

    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('distro.iso')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it.each(['largest', 'cold'] as const)('ignores a late %s page after the filter changes', async (mode) => {
    const user = userEvent.setup()
    const first = makeEntry({ path: '/first.txt' })
    const stale = makeEntry({ id: { scope: 0, entry: 2 }, path: '/stale.txt' })
    const filtered = makeEntry({ id: { scope: 0, entry: 3 }, path: '/filtered.txt', size: 120 * 1024 ** 2 })
    const initialPage = { totalCount: 2, totalBytes: first.size + stale.size, items: [first], hasMore: true }
    const results: FileToolsResults = {
      cachedFolders: 0,
      mounts: [baseMounts[0]],
      roots: [makeEntry({ id: { scope: 0, entry: 0 }, path: '/', directory: true, canBrowse: true, category: null })],
      emptyFolders: [],
      duplicates: [],
      candidates: [],
      insights: makeInsights({ initialLargest: initialPage, initialCold: initialPage }),
    }
    api.fileToolsMounts.mockResolvedValue({ mounts: [baseMounts[0]], sharedUnavailable: false })
    api.beginFileTools.mockResolvedValue('scan-pagination')
    api.scanFileTools.mockResolvedValue(results)
    let resolveOld!: (page: FileToolsInsightsPage) => void
    let rejectOld!: (error: Error) => void
    const oldPage = new Promise<FileToolsInsightsPage>((resolve, reject) => {
      resolveOld = resolve
      rejectOld = reject
    })
    let resolveFiltered!: (page: FileToolsInsightsPage) => void
    const newPage = new Promise<FileToolsInsightsPage>((resolve) => { resolveFiltered = resolve })
    api.fileToolsInsightsFiles.mockImplementation((_id, query) => {
      if (query.offset === 1) return oldPage
      if (query.mode === 'largest' && query.minSize === 10 * 1024 ** 2) return Promise.resolve(initialPage)
      return newPage
    })

    render(<FileToolsWorkspace initialTool="insights" currentMountId="main" currentPath="/" onRemoteChange={vi.fn()} />)
    await screen.findByRole('checkbox', { name: 'Koofr' })
    await user.click(screen.getByRole('button', { name: '开始扫描' }))
    if (mode === 'cold') {
      await user.click(await screen.findByRole('tab', { name: /冷数据/ }))
    } else {
      await user.click(await screen.findByRole('button', { name: '≥ 10 MB' }))
    }
    await user.click(await screen.findByRole('button', { name: '显示更多' }))
    expect(api.fileToolsInsightsFiles).toHaveBeenLastCalledWith('scan-pagination', expect.objectContaining({ mode, offset: 1 }))

    await user.click(screen.getByRole('button', { name: mode === 'cold' ? '90 天' : '≥ 100 MB' }))
    expect(api.fileToolsInsightsFiles).toHaveBeenLastCalledWith('scan-pagination', expect.objectContaining({ mode, offset: 0 }))

    if (mode === 'cold') {
      await act(async () => { rejectOld(new Error('obsolete page')) })
      expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
      expect(screen.getByText('正在筛查长期未修改文件…')).toBeTruthy()
    }
    await act(async () => {
      resolveFiltered({ totalCount: 1, totalBytes: filtered.size, items: [filtered], hasMore: false })
    })
    if (mode === 'largest') {
      await act(async () => { resolveOld({ ...initialPage, items: [stale], hasMore: false }) })
    }
    expect(await screen.findByText('filtered.txt')).toBeTruthy()
    expect(screen.queryByText('stale.txt')).toBeNull()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('opens cloud batch rename directly without scanning, previews changes, blocks conflicts, and submits renames', async () => {
    const user = userEvent.setup()
    const onRemoteChange = vi.fn()
    const listing: BatchRenameListing = {
      mountId: 'main',
      path: '/Photos',
      folderProtectedReason: null,
      entries: [
        {
          name: 'IMG_1.jpg',
          path: '/Photos/IMG_1.jpg',
          directory: false,
          size: 1024,
          modified: 1_700_000_000_000,
          contentType: 'image/jpeg',
          protectedReason: null,
        },
        {
          name: 'IMG_2.jpg',
          path: '/Photos/IMG_2.jpg',
          directory: false,
          size: 2048,
          modified: 1_700_000_000_000,
          contentType: 'image/jpeg',
          protectedReason: null,
        },
        {
          name: 'keep.jpg',
          path: '/Photos/keep.jpg',
          directory: false,
          size: 512,
          modified: 1_700_000_000_000,
          contentType: 'image/jpeg',
          protectedReason: null,
        },
      ],
    }

    api.fileToolsMounts.mockResolvedValue({ mounts: [baseMounts[0]], sharedUnavailable: false })
    api.fileToolsRenameList.mockResolvedValue(listing)
    api.executeFileToolsBatchRename.mockResolvedValue({
      total: 2,
      renamed: 2,
      skipped: 0,
      failed: 0,
      cancelled: 0,
      items: [
        { oldPath: '/Photos/IMG_1.jpg', newPath: '/Photos/Trip_1.jpg', status: 'renamed', errorCode: null, errorMessage: null, recoveryPaths: [] },
        { oldPath: '/Photos/IMG_2.jpg', newPath: '/Photos/Trip_2.jpg', status: 'renamed', errorCode: null, errorMessage: null, recoveryPaths: [] },
      ],
    })

    render(<FileToolsWorkspace initialTool="rename" currentMountId="main" currentPath="/Photos" onRemoteChange={onRemoteChange} />)
    await screen.findByRole('heading', { name: '批量重命名' })
    expect(api.beginFileTools).not.toHaveBeenCalled()
    expect((await screen.findAllByText('IMG_1.jpg')).length).toBeGreaterThanOrEqual(1)

    // Deselect keep.jpg so its name remains occupied, then make IMG_1 collide with keep.jpg.
    await user.click(screen.getByRole('checkbox', { name: '选择 keep.jpg' }))
    await user.click(screen.getByRole('checkbox', { name: '选择 IMG_2.jpg' }))
    const findInput = screen.getByLabelText('查找')
    const replaceInput = screen.getByLabelText('替换为')
    await user.type(findInput, 'IMG_1')
    await user.type(replaceInput, 'keep')

    expect(await screen.findByText('与当前目录中未更改的同名项目冲突')).toBeTruthy()
    const submitBtn = screen.getByRole('button', { name: /提交批量重命名/ })
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true)

    // Fix rule to rename both IMG_1 and IMG_2 cleanly without collision.
    await user.click(screen.getByRole('checkbox', { name: '选择 IMG_2.jpg' }))
    await user.clear(findInput)
    await user.clear(replaceInput)
    await user.type(findInput, 'IMG_')
    await user.type(replaceInput, 'Trip_')

    expect(await screen.findByText('Trip_1.jpg')).toBeTruthy()
    expect(screen.getByText('Trip_2.jpg')).toBeTruthy()
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false)

    await user.click(submitBtn)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Trip_1.jpg')).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: '开始重命名' }))

    expect(api.executeFileToolsBatchRename).toHaveBeenCalledWith(
      expect.any(String),
      'main',
      '/Photos',
      [
        { oldPath: '/Photos/IMG_1.jpg', newName: 'Trip_1.jpg', expectedModified: 1_700_000_000_000 },
        { oldPath: '/Photos/IMG_2.jpg', newName: 'Trip_2.jpg', expectedModified: 1_700_000_000_000 },
      ],
      expect.any(Function),
    )
    expect(onRemoteChange).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/已完成 2 项批量重命名/)).toBeTruthy()
  })

  it('keeps scanning in the background across tab and tool switches and cancels or errors on the active tool', async () => {
    const user = userEvent.setup()
    const onBackgroundScanComplete = vi.fn()
    let resolveScan!: (value: FileToolsResults) => void
    let reportProgress!: (progress: FileToolsProgress) => void

    const finishedResults: FileToolsResults = {
      cachedFolders: 2,
      mounts: [baseMounts[0]],
      roots: [
        makeEntry({ id: { scope: 0, entry: 0 }, path: '/', size: 9216, files: 4, directory: true, canBrowse: true, category: null }),
      ],
      emptyFolders: [
        makeEntry({ id: { scope: 0, entry: 3 }, path: '/Scratch/Empty', size: 0, files: 0, directory: true, removable: true, category: null }),
      ],
      duplicates: [],
      candidates: [],
      insights: makeInsights(),
    }

    api.fileToolsMounts.mockResolvedValue({ mounts: [baseMounts[0]], sharedUnavailable: false })
    api.fileToolsRenameList.mockResolvedValue({ mountId: 'main', path: '/', folderProtectedReason: null, entries: [] })
    api.beginFileTools.mockResolvedValueOnce('scan-bg').mockResolvedValueOnce('scan-cancel').mockResolvedValueOnce('scan-err')
    api.scanFileTools.mockImplementationOnce((_id, _scopes, onProgress) => {
      reportProgress = onProgress
      return new Promise<FileToolsResults>((resolve) => {
        resolveScan = resolve
      })
    })

    function TabHarness({ authState = 'signedIn' }: { readonly authState?: string }) {
      const [activeTab, setActiveTab] = useState<'files' | 'fileTools'>('fileTools')
      const controller = useFileToolsManager({
        authState,
        initialTool: 'usage',
        onRemoteChange: vi.fn(),
        onBackgroundScanComplete: () => {
          if (activeTab !== 'fileTools') onBackgroundScanComplete()
        },
      })
      return (
        <div>
          <button type="button" onClick={() => setActiveTab('files')}>切换到我的文件</button>
          <button type="button" onClick={() => setActiveTab('fileTools')}>切换到文件工具</button>
          <button type="button" onClick={() => { controller.setView('rename'); setActiveTab('fileTools') }}>切换到批量重命名</button>
          <button type="button" onClick={() => { controller.setView('empty'); setActiveTab('fileTools') }}>切换到空文件夹</button>
          {activeTab === 'fileTools' ? (
            <FileToolsWorkspace
              currentMountId="main"
              currentPath="/"
              onRemoteChange={vi.fn()}
              controller={controller}
            />
          ) : (
            <div>我的文件页面</div>
          )}
        </div>
      )
    }

    const { rerender } = render(<TabHarness />)
    await screen.findByRole('checkbox', { name: 'Koofr' })
    await user.click(screen.getByRole('button', { name: '开始扫描' }))
    expect(await screen.findByText('正在扫描云端目录…')).toBeTruthy()

    // Switching to Batch Rename during an active scan remains usable and is not blocked.
    await user.click(screen.getByRole('button', { name: '切换到批量重命名' }))
    expect(await screen.findByRole('heading', { name: '批量重命名' })).toBeTruthy()

    // Switch back to a scan tool and then away to another main tab while scanning runs.
    await user.click(screen.getByRole('button', { name: '切换到空文件夹' }))
    expect(await screen.findByText('正在扫描云端目录…')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '切换到我的文件' }))
    expect(screen.getByText('我的文件页面')).toBeTruthy()
    expect(api.closeFileTools).not.toHaveBeenCalled()

    // Progress updates and completion happen while away from File Tools.
    act(() => {
      reportProgress({ folders: 18, bytes: 0 })
    })
    await user.click(screen.getByRole('button', { name: '切换到文件工具' }))
    expect(screen.getByText('18')).toBeTruthy()

    // Switch away again, let the scan finish in the background, then return.
    await user.click(screen.getByRole('button', { name: '切换到我的文件' }))
    await act(async () => {
      resolveScan(finishedResults)
      await Promise.resolve()
    })
    expect(onBackgroundScanComplete).toHaveBeenCalledTimes(1)
    expect(api.closeFileTools).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '切换到文件工具' }))
    expect(await screen.findByText('Empty')).toBeTruthy()
    expect(api.fileToolsMounts).toHaveBeenCalledTimes(1)

    // Manual cancel stops the active scan, closes the run, and stays on the active tool.
    api.scanFileTools.mockImplementationOnce(() => new Promise<FileToolsResults>(() => {}))
    await user.click(screen.getByRole('button', { name: '重新扫描' }))
    expect(await screen.findByText('正在扫描云端目录…')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '取消扫描' }))
    expect(api.closeFileTools).toHaveBeenCalledWith('scan-cancel')
    expect(await screen.findByText('扫描已取消。')).toBeTruthy()
    expect(screen.getByRole('heading', { name: '空文件夹' })).toBeTruthy()

    // Scan error cancels the failed run and surfaces the error on the active tool.
    api.scanFileTools.mockRejectedValueOnce(new Error('network'))
    await user.click(screen.getByRole('button', { name: '开始扫描' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(api.closeFileTools).toHaveBeenCalledWith('scan-err')
    expect(screen.getByRole('heading', { name: '空文件夹' })).toBeTruthy()

    // Signing out resets cleanly.
    rerender(<TabHarness authState="signedOut" />)
  })
})
