import {
  ArchiveRestore,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Eye,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Info,
  Minus,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Scissors,
  Share2,
  Trash2,
  X,
} from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { FileTypeIcon } from '../../components/FileTypeIcon'
import { Modal } from '../../components/Modal'
import { isPreviewableFile } from '../../preview'
import {
  computeListStepIndex,
  isEditableTarget,
  isInteractiveElement,
  isRefreshShortcut,
} from '../../shortcuts'
import type { KoofrMount, RemoteFile } from '../../types/backend'
import type { DownloadTarget, UploadMode } from '../../types/files'
import { UploadModeMenu } from './UploadModeMenu'
import { FileContextMenu, type FileMenuAction } from './FileContextMenu'
import { useFileDragSelection } from './useFileDragSelection'
import { splitPackageNameHint, useSplitPackages } from './useSplitPackages'
import {
  fileKind,
  fileKindByName,
  formatBytes,
  formatModified,
  isDirectory,
  pathCrumbs,
} from '../../utils/format'

type SortKey = 'name' | 'modified' | 'size'
type SortDir = 'asc' | 'desc'

interface FileWorkspaceProps {
  mounts: KoofrMount[]
  activeMountId: string
  path: string
  files: RemoteFile[]
  loading: boolean
  error: string
  lastSyncedAt: Date | null
  onMountChange: (mountId: string) => void
  onNavigate: (path: string) => void
  onRefresh: () => void
  onCreateFolder: () => void
  onUpload: (mode: UploadMode) => void
  onDownload: (file: DownloadTarget | DownloadTarget[]) => void
  onPreview: (file: RemoteFile) => void
  onShare: (file: RemoteFile) => void
  onRename: (file: RemoteFile) => void
  onMove: (files: RemoteFile[]) => void
  onCopy?: (files: RemoteFile[]) => void
  onDelete: (files: RemoteFile[]) => void
  isCurrentFolderPinned?: boolean
  onTogglePinCurrentFolder?: () => void
  onTogglePinFolder?: (file: RemoteFile) => void
  isFolderPinned?: (file: RemoteFile) => boolean
  onSearch?: () => void
  canGoBack?: boolean
  canGoForward?: boolean
  onHistory?: (direction: -1 | 1) => void
  clipboard?: {
    canPaste: boolean
    cutPaths: ReadonlySet<string>
    stage: (files: RemoteFile[], mode: 'cut' | 'copy') => void
    paste: () => void
  }
}

const EMPTY_SELECTION = new Set<string>()
const RESTORE_SPLIT_LABEL = '下载并还原为原文件'

function directoryHeading(path: string, activeMount?: KoofrMount) {
  if (path === '/') return activeMount?.name || '我的文件'
  return path.split('/').filter(Boolean).at(-1) ?? '我的文件'
}

function parentDirectory(path: string) {
  const segments = path.split('/').filter(Boolean)
  segments.pop()
  return segments.length > 0 ? `/${segments.join('/')}` : '/'
}

export const FileWorkspace = memo(function FileWorkspace({
  mounts,
  activeMountId,
  path,
  files,
  loading,
  error,
  lastSyncedAt,
  onMountChange,
  onNavigate,
  onRefresh,
  onCreateFolder,
  onUpload,
  onDownload,
  onPreview,
  onShare,
  onRename,
  onMove,
  onCopy,
  onDelete,
  isCurrentFolderPinned = false,
  onTogglePinCurrentFolder,
  onTogglePinFolder,
  isFolderPinned,
  onSearch,
  canGoBack,
  canGoForward,
  onHistory,
  clipboard,
}: FileWorkspaceProps) {
  const [address, setAddress] = useState<{ scope: string; value: string } | null>(null)
  const [contextMenu, setContextMenu] = useState<{ scope: string; x: number; y: number; files: RemoteFile[] } | null>(null)
  const [properties, setProperties] = useState<RemoteFile | null>(null)
  const [sortKey, setSortKey] = useState<SortKey>('name')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const scope = `${activeMountId}:${path}`
  const [selection, setSelection] = useState<{
    scope: string
    ids: Set<string>
    anchor: string | null
    /** Keyboard cursor; falls back to the anchor when unset. */
    focus?: string | null
  }>({
    scope,
    ids: EMPTY_SELECTION,
    anchor: null,
  })
  if (selection.scope !== scope) {
    setSelection({ scope, ids: EMPTY_SELECTION, anchor: null })
  }
  const selectedIds = selection.scope === scope ? selection.ids : EMPTY_SELECTION
  const activeMount = mounts.find((mount) => mount.id === activeMountId)
  const currentMenu = contextMenu?.scope === scope ? contextMenu : null
  const currentAddress = address?.scope === scope ? address : null
  const listRef = useRef<HTMLElement>(null)
  const { packages: splitPackages, hints: splitNameHints, isChecking: isCheckingSplitPackage } = useSplitPackages(activeMountId, files, !loading && !error, listRef)
  const closeContextMenu = useCallback(() => setContextMenu(null), [])
  const clearSelection = useCallback(() => setSelection({ scope, ids: EMPTY_SELECTION, anchor: null }), [scope])

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((current) => (current === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir(key === 'name' ? 'asc' : 'desc')
    }
  }

  const visibleFiles = useMemo(() => {
    const direction = sortDir === 'asc' ? 1 : -1
    return [...files].sort((left, right) => {
      const directoryOrder = Number(isDirectory(right)) - Number(isDirectory(left))
      if (directoryOrder !== 0) return directoryOrder
      if (sortKey === 'modified') {
        const diff = (left.modified - right.modified) * direction
        if (diff !== 0) return diff
      } else if (sortKey === 'size') {
        const diff = ((left.size ?? 0) - (right.size ?? 0)) * direction
        if (diff !== 0) return diff
      }
      return left.name.localeCompare(right.name, 'zh-CN', { numeric: true }) * direction
    })
  }, [files, sortDir, sortKey])

  const selectedFiles = useMemo(
    () => files.filter((file) => selectedIds.has(file.path)),
    [files, selectedIds],
  )

  const selectItem = (id: string, event: ReactMouseEvent, fromCheckbox = false) => {
    const additive = fromCheckbox || event.ctrlKey || event.metaKey
    const extend = event.shiftKey
    setSelection((current) => {
      if (extend && current.anchor) {
        const start = visibleFiles.findIndex((file) => file.path === current.anchor)
        const end = visibleFiles.findIndex((file) => file.path === id)
        if (start >= 0 && end >= 0) {
          const next = new Set(additive ? current.ids : EMPTY_SELECTION)
          const remove = fromCheckbox && current.ids.has(id)
          for (let index = Math.min(start, end); index <= Math.max(start, end); index += 1) {
            const path = visibleFiles[index].path
            if (remove) next.delete(path)
            else next.add(path)
          }
          return { scope, ids: next, anchor: current.anchor, focus: id }
        }
      }
      if (!additive) return { scope, ids: new Set([id]), anchor: id, focus: id }
      const next = new Set(current.ids)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return { scope, ids: next, anchor: id, focus: id }
    })
  }

  const allVisibleSelected = visibleFiles.length > 0 && selectedFiles.length === visibleFiles.length
  const selectAll = useCallback(() => {
    setSelection({
      scope,
      ids: new Set(visibleFiles.map((file) => file.path)),
      anchor: visibleFiles[0]?.path ?? null,
    })
  }, [scope, visibleFiles])

  const focusPath = selection.scope === scope ? selection.focus ?? selection.anchor ?? null : null
  const singleSelection = selectedFiles.length === 1 ? selectedFiles[0] : null
  const selectedSplitPackage = singleSelection ? splitPackages.get(singleSelection.path) : undefined
  const previewableSelection = singleSelection && isPreviewableFile(singleSelection) ? singleSelection : null
  const canModify = Boolean(activeMountId) && !loading && !error
  const dragSelection = useFileDragSelection(scope, visibleFiles, selectedIds, canModify && !currentMenu, (ids) => {
    setSelection({ scope, ids, anchor: visibleFiles.find((file) => ids.has(file.path))?.path ?? null })
  })
  const displayedSelection = dragSelection.preview ?? selectedIds

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (event.defaultPrevented || document.querySelector('dialog[open]') || currentMenu) return
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && onHistory) {
        event.preventDefault()
        onHistory(event.key === 'ArrowLeft' ? -1 : 1)
        return
      }
      if (isRefreshShortcut(event)) {
        event.preventDefault()
        if (!loading) onRefresh()
        return
      }
      const plainAlt = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      if (plainAlt && event.key === 'ArrowUp' && path !== '/' && !isEditableTarget(target)) {
        event.preventDefault()
        onNavigate(parentDirectory(path))
        return
      }
      if (plainAlt && event.key === 'Enter' && singleSelection && !isEditableTarget(target)) {
        event.preventDefault()
        setProperties(singleSelection)
        return
      }
      if (isEditableTarget(target)) return
      const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey ? event.key.toLowerCase() : ''
      const noModifier = !event.ctrlKey && !event.metaKey && !event.altKey
      if (shortcut === 'l' && !event.shiftKey && activeMountId) {
        event.preventDefault()
        setAddress({ scope, value: path })
      } else if (shortcut === 'a' && !event.shiftKey) {
        if (visibleFiles.length === 0) return
        event.preventDefault()
        selectAll()
      } else if (shortcut === 'n' && event.shiftKey && canModify) {
        event.preventDefault()
        onCreateFolder()
      } else if (shortcut === 'u' && canModify) {
        event.preventDefault()
        onUpload(event.shiftKey ? 'folder' : 'compatible')
      } else if (shortcut === 'd' && !event.shiftKey && selectedFiles.length > 0) {
        event.preventDefault()
        downloadSelection(selectedFiles)
      } else if (event.key === 'Escape' && selectedFiles.length > 0) {
        event.preventDefault()
        clearSelection()
      } else if (event.key === 'F2' && singleSelection) {
        event.preventDefault()
        onRename(singleSelection)
      } else if (event.key === 'Delete' && selectedFiles.length > 0) {
        event.preventDefault()
        onDelete(selectedFiles)
      } else if (event.key === 'Backspace' && path !== '/') {
        event.preventDefault()
        onNavigate(parentDirectory(path))
      } else if ((shortcut === 'c' || shortcut === 'x') && !event.shiftKey && canModify && clipboard && selectedFiles.length) {
        if (shortcut === 'c' && window.getSelection()?.toString()) return
        event.preventDefault()
        clipboard.stage(selectedFiles, shortcut === 'x' ? 'cut' : 'copy')
      } else if (shortcut === 'v' && !event.shiftKey && canModify && clipboard?.canPaste) {
        event.preventDefault()
        clipboard.paste()
      } else if (noModifier && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && visibleFiles.length > 0) {
        const currentIndex = focusPath ? visibleFiles.findIndex((file) => file.path === focusPath) : -1
        const nextIndex = computeListStepIndex(event.key, currentIndex, visibleFiles.length)
        if (nextIndex === null) return
        event.preventDefault()
        const nextPath = visibleFiles[nextIndex].path
        setSelection((current) => {
          const anchorPath = event.shiftKey && current.scope === scope && current.anchor ? current.anchor : nextPath
          const anchorIndex = visibleFiles.findIndex((file) => file.path === anchorPath)
          const from = Math.min(anchorIndex < 0 ? nextIndex : anchorIndex, nextIndex)
          const to = Math.max(anchorIndex < 0 ? nextIndex : anchorIndex, nextIndex)
          const ids = new Set(visibleFiles.slice(from, to + 1).map((file) => file.path))
          return { scope, ids, anchor: anchorPath, focus: nextPath }
        })
        const row = listRef.current?.querySelectorAll<HTMLElement>('[data-selection-path]')[nextIndex]
        row?.querySelector<HTMLButtonElement>('.file-name')?.focus({ preventScroll: true })
        row?.scrollIntoView?.({ block: 'nearest' })
      } else if (event.key === 'Enter' && !event.shiftKey && noModifier && singleSelection && !isInteractiveElement(target)) {
        event.preventDefault()
        if (!event.repeat) openItem(singleSelection)
      } else if (event.code === 'Space' && previewableSelection && noModifier &&
        (!(target instanceof HTMLButtonElement) || target.classList.contains('file-name'))) {
        event.preventDefault()
        if (!event.repeat) onPreview(previewableSelection)
      } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        const rect = target instanceof HTMLElement ? target.getBoundingClientRect() : null
        event.preventDefault()
        setContextMenu({ scope, x: rect?.left ?? 0, y: rect?.bottom ?? 0, files: selectedFiles })
      }
    }
    const handleMouseHistory = (event: MouseEvent) => {
      if ((event.button !== 3 && event.button !== 4) || !onHistory) return
      event.preventDefault()
      if (event.type === 'mousedown' && !document.querySelector('dialog[open]')) {
        closeContextMenu()
        onHistory(event.button === 3 ? -1 : 1)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('mousedown', handleMouseHistory)
    document.addEventListener('auxclick', handleMouseHistory)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('mousedown', handleMouseHistory)
      document.removeEventListener('auxclick', handleMouseHistory)
    }
  })

  const openItem = (file: RemoteFile) => {
    if (isDirectory(file)) onNavigate(file.path)
    else if (isPreviewableFile(file)) onPreview(file)
    else onDownload(file)
  }

  const downloadSelection = (targets: RemoteFile[]) => onDownload(targets.length === 1 ? targets[0] : targets)

  const showContextMenu = (event: ReactMouseEvent, file?: RemoteFile) => {
    event.preventDefault()
    event.stopPropagation()
    const targets = !file ? [] : selectedIds.has(file.path) ? selectedFiles : [file]
    if (file && !selectedIds.has(file.path)) {
      setSelection({ scope, ids: new Set([file.path]), anchor: file.path })
    }
    setContextMenu({ scope, x: event.clientX, y: event.clientY, files: targets })
  }

  const menuActions = (targets: RemoteFile[]): FileMenuAction[] => {
    const single = targets.length === 1 ? targets[0] : null
    const actions: FileMenuAction[] = []
    if (single && isDirectory(single)) {
      actions.push({ label: '打开', icon: <Folder size={15} />, run: () => onNavigate(single.path), shortcut: 'Enter' })
      if (onTogglePinFolder && isFolderPinned) {
        const pinned = isFolderPinned(single)
        actions.push({
          label: pinned ? '取消固定' : '固定到收藏夹',
          icon: pinned ? <PinOff size={15} /> : <Pin size={15} />,
          run: () => onTogglePinFolder(single),
        })
      }
    } else if (single && isPreviewableFile(single)) {
      actions.push({ label: '预览', icon: <Eye size={15} />, run: () => onPreview(single), shortcut: '空格', shortcutTranslatable: true })
    }
    if (targets.length) {
      const splitRestore = single && splitPackages.get(single.path)
      if (single && splitRestore) {
        actions.push({
          label: RESTORE_SPLIT_LABEL,
          icon: <ArchiveRestore size={15} />,
          run: () => onDownload({ ...single, splitRestore }),
        })
      }
      actions.push({ label: '下载', icon: <ArrowDownToLine size={15} />, run: () => downloadSelection(targets), shortcut: 'Ctrl+D' })
      if (single) {
        actions.push(
          { label: '分享', icon: <Share2 size={15} />, run: () => onShare(single) },
          { label: '重命名', icon: <Pencil size={15} />, run: () => onRename(single), shortcut: 'F2' },
        )
      }
      if (clipboard) {
        actions.push(
          { label: '剪切', icon: <Scissors size={15} />, run: () => clipboard.stage(targets, 'cut'), shortcut: 'Ctrl+X' },
          { label: '复制', icon: <Copy size={15} />, run: () => clipboard.stage(targets, 'copy'), shortcut: 'Ctrl+C' },
        )
      }
      actions.push({ label: '移动到…', icon: <FolderInput size={15} />, run: () => onMove(targets) })
      if (onCopy) actions.push({ label: '复制到…', icon: <Copy size={15} />, run: () => onCopy(targets) })
      if (single) actions.push({ label: '属性', icon: <Info size={15} />, run: () => setProperties(single), shortcut: 'Alt+Enter' })
      actions.push({ label: '删除', icon: <Trash2 size={15} />, run: () => onDelete(targets), danger: true, shortcut: 'Del' })
      return actions
    }
    if (clipboard) actions.push({
      label: '粘贴', icon: <ClipboardPaste size={15} />, run: clipboard.paste, disabled: !canModify || !clipboard.canPaste, shortcut: 'Ctrl+V',
    })
    actions.push(
      { label: '新建文件夹', icon: <FolderPlus size={15} />, run: onCreateFolder, disabled: !canModify, shortcut: 'Ctrl+Shift+N' },
      { label: '上传文件', icon: <FolderInput size={15} />, run: () => onUpload('compatible'), disabled: !canModify, shortcut: 'Ctrl+U' },
      { label: '上传文件夹', icon: <FolderInput size={15} />, run: () => onUpload('folder'), disabled: !canModify, shortcut: 'Ctrl+Shift+U' },
      { label: '刷新当前文件夹', icon: <RefreshCw size={15} />, run: onRefresh, disabled: loading, shortcut: 'F5' },
    )
    if (onTogglePinCurrentFolder && activeMountId) {
      actions.push({
        label: isCurrentFolderPinned ? '取消固定当前文件夹' : '固定当前文件夹到收藏夹',
        icon: isCurrentFolderPinned ? <PinOff size={15} /> : <Pin size={15} />,
        run: onTogglePinCurrentFolder,
      })
    }
    return actions
  }
  const crumbs = pathCrumbs(path)
  const syncedText = lastSyncedAt
    ? `更新于 ${lastSyncedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
    : '尚未更新'

  const workspace = (
    <main className="workspace files-workspace" onContextMenu={(event) => {
      if (!(event.target instanceof Element) || event.target.closest('.top-actions')) return
      if (event.target.closest('.file-list, .workspace__heading-row')) {
        showContextMenu(event)
      }
    }}>
      <div className="workspace__topbar workspace__topbar--files">
        <div className="history-buttons">
          <button type="button" className="icon-button" aria-label="后退" title="后退 (Alt+←)"
            disabled={!canGoBack} onClick={() => onHistory?.(-1)}><ArrowLeft size={16} /></button>
          <button type="button" className="icon-button" aria-label="前进" title="前进 (Alt+→)"
            disabled={!canGoForward} onClick={() => onHistory?.(1)}><ArrowRight size={16} /></button>
        </div>
        <nav className="breadcrumb" aria-label="当前文件夹路径">
          <select
            className="mount-select"
            value={activeMountId}
            aria-label="存储位置"
            disabled={loading || mounts.length === 0}
            onChange={(event) => onMountChange(event.target.value)}
          >
            {mounts.map((mount) => <option translate="no" value={mount.id} key={mount.id}>{mount.name}</option>)}
          </select>
          {currentAddress ? (
            <form className="breadcrumb__form" onSubmit={(event) => {
              event.preventDefault()
              const next = currentAddress.value
              if (!next.startsWith('/')) return
              setAddress(null)
              onNavigate(next.length > 1 ? next.replace(/\/+$/, '') || '/' : next)
            }}>
              <input autoFocus value={currentAddress.value} aria-label="文件夹路径" required pattern="/.*"
                onFocus={(event) => event.currentTarget.select()}
                onBlur={() => setAddress(null)}
                onChange={(event) => setAddress({ scope, value: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setAddress(null)
                }} />
            </form>
          ) : (
            <>
              <span>/</span>
              <button type="button" aria-current={path === '/' ? 'location' : undefined} onClick={() =>
                path === '/' ? setAddress({ scope, value: path }) : onNavigate('/')}>根目录</button>
              {crumbs.map((crumb) => (
                <span className="breadcrumb__segment" key={crumb.path}>
                  <span>/</span>
                  <button translate="no" type="button" aria-current={crumb.path === path ? 'location' : undefined}
                    onClick={() => crumb.path === path ? setAddress({ scope, value: path }) : onNavigate(crumb.path)}>
                    {crumb.label}
                  </button>
                </span>
              ))}
              <button className="breadcrumb__edit" type="button" aria-label="输入路径" title="输入路径 (Ctrl+L)"
                disabled={!activeMountId} onClick={() => setAddress({ scope, value: path })}><Pencil size={13} /></button>
            </>
          )}
        </nav>
        <button className="search-box workspace-search" type="button" onClick={onSearch} disabled={!onSearch}
          aria-label="搜索云端文件" title="搜索云端文件 (Ctrl+K)" aria-keyshortcuts="Control+K">
          <Search size={15} strokeWidth={1.8} /><span>搜索云端文件</span><kbd aria-hidden="true">Ctrl+K</kbd>
        </button>
        <div className="top-actions">
          {onTogglePinCurrentFolder && activeMountId ? (
            <button
              className={`secondary-button${isCurrentFolderPinned ? ' secondary-button--active' : ''}`}
              type="button"
              title={isCurrentFolderPinned ? '取消固定当前文件夹' : '固定当前文件夹到收藏夹'}
              aria-pressed={isCurrentFolderPinned}
              onClick={onTogglePinCurrentFolder}
            >
              {isCurrentFolderPinned ? <PinOff size={15} strokeWidth={1.8} /> : <Pin size={15} strokeWidth={1.8} />}
              {isCurrentFolderPinned ? '已固定' : '固定'}
            </button>
          ) : null}
          <button className="icon-button icon-button--bordered" type="button" aria-label="刷新当前文件夹" title="刷新当前文件夹 (F5)" disabled={loading} onClick={onRefresh}>
            <RefreshCw className={loading ? 'icon-spin' : ''} size={15} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      <div className="workspace__heading-row">
        <header className="workspace__heading">
          <h1 translate={path === '/' && !activeMount?.name ? undefined : 'no'}>{directoryHeading(path, activeMount)}</h1>
          <p>{files.length} 个项目 · {loading ? '正在刷新…' : syncedText}</p>
        </header>

        {selectedFiles.length > 0 ? (
          <div className="selection-toolbar selection-toolbar--workspace" role="group" aria-label="所选文件操作">
            <strong>{selectedFiles.length}</strong><span>已选中</span>
            <button className="selection-toolbar__clear" type="button" onClick={clearSelection} data-key="Esc">
              <X size={14} aria-hidden="true" />清除选择
            </button>
            <i aria-hidden="true" />
            <div className="selection-toolbar__actions">
              {singleSelection && selectedSplitPackage ? (
                <button type="button"
                  onClick={() => onDownload({ ...singleSelection, splitRestore: selectedSplitPackage })}>
                  <ArchiveRestore size={15} strokeWidth={1.8} />{RESTORE_SPLIT_LABEL}
                </button>
              ) : null}
              <button type="button" data-key="Ctrl+D" onClick={() => downloadSelection(selectedFiles)}>
                <ArrowDownToLine size={15} strokeWidth={1.8} />下载
              </button>
              {previewableSelection && (
                <button type="button" data-key="空格" onClick={() => onPreview(previewableSelection)}>
                  <Eye size={15} strokeWidth={1.8} />预览
                </button>
              )}
              {singleSelection && (
                <>
                  <button type="button" onClick={() => onShare(singleSelection)}>
                    <Share2 size={15} strokeWidth={1.8} />分享
                  </button>
                  <button type="button" data-key="F2" onClick={() => onRename(singleSelection)}>
                    <Pencil size={15} strokeWidth={1.8} />重命名
                  </button>
                </>
              )}
              <button type="button" onClick={() => onMove(selectedFiles)}>
                <FolderInput size={15} strokeWidth={1.8} />移动
              </button>
              {onCopy && (
                <button type="button" onClick={() => onCopy(selectedFiles)}>
                  <Copy size={15} strokeWidth={1.8} />复制
                </button>
              )}
              <button className="selection-action--danger" type="button" data-key="Delete" onClick={() => onDelete(selectedFiles)}>
                <Trash2 size={15} strokeWidth={1.8} />删除
              </button>
            </div>
          </div>
        ) : null}
        <div className="top-actions">
          <button
            className="secondary-button"
            type="button"
            data-key="Ctrl+Shift+N"
            disabled={!activeMountId || loading}
            onClick={onCreateFolder}
          >
            <FolderPlus size={15} strokeWidth={1.8} />
            新建文件夹
          </button>
          <UploadModeMenu disabled={!canModify} onSelect={onUpload} />
        </div>
      </div>

      <section
        ref={listRef}
        className={`file-list file-list--workspace${displayedSelection.size > 0 ? ' file-list--has-selection' : ''}`}
        role="grid"
        aria-label="文件列表"
        aria-busy={loading}
        aria-multiselectable="true"
        onPointerDown={dragSelection.onPointerDown}
        onClickCapture={dragSelection.onClickCapture}
        onClick={(event) => {
          if (selectedFiles.length && event.target instanceof Element && !event.target.closest('.file-row, button')) {
            clearSelection()
          }
        }}
        onScroll={closeContextMenu}
      >
        <div ref={dragSelection.frameRef} className="file-selection-frame" aria-hidden="true" hidden />
        <div className="file-row file-row--header" role="row">
          <button
            className={`checkbox${selectedFiles.length ? ' checkbox--checked' : ''}`}
            type="button"
            role="checkbox"
            aria-checked={allVisibleSelected ? true : selectedFiles.length > 0 ? 'mixed' : false}
            onClick={allVisibleSelected ? clearSelection : selectAll}
            aria-label={allVisibleSelected ? '取消全选' : '全选当前项目'}
            disabled={visibleFiles.length === 0}
          >
            {allVisibleSelected ? <Check size={12} strokeWidth={2.4} /> :
              selectedFiles.length > 0 ? <Minus size={12} strokeWidth={2.4} /> : null}
          </button>
          <span role="columnheader" aria-sort={sortKey === 'name' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
            <button
              className={`column-sort${sortKey === 'name' ? ' column-sort--active' : ''}`}
              type="button"
              onClick={() => toggleSort('name')}
            >
              名称
              {sortKey === 'name' ? (sortDir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />) : null}
            </button>
          </span>
          <span role="columnheader" aria-sort={sortKey === 'modified' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
            <button
              className={`column-sort${sortKey === 'modified' ? ' column-sort--active' : ''}`}
              type="button"
              onClick={() => toggleSort('modified')}
            >
              修改时间
              {sortKey === 'modified' ? (sortDir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />) : null}
            </button>
          </span>
          <span className="file-cell--size" role="columnheader" aria-sort={sortKey === 'size' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
            <button
              className={`column-sort${sortKey === 'size' ? ' column-sort--active' : ''}`}
              type="button"
              onClick={() => toggleSort('size')}
            >
              大小
              {sortKey === 'size' ? (sortDir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />) : null}
            </button>
          </span>
          <span role="columnheader" aria-hidden="true" />
        </div>

        {path !== '/' ? (
          <div className="file-row file-row--parent" role="row">
            <span role="gridcell" aria-hidden="true" />
            <button className="file-name file-name--button" type="button" onClick={() => onNavigate(parentDirectory(path))}>
              <FileTypeIcon kind="folder" />
              <strong>..</strong>
            </button>
            <span role="gridcell">返回上一级目录</span>
            <span className="file-cell--size" role="gridcell" />
            <button className="row-action" type="button" aria-label="返回上一级目录" onClick={() => onNavigate(parentDirectory(path))}>
              <ArrowUp size={15} strokeWidth={1.8} />
            </button>
          </div>
        ) : null}

        <div className="file-rows-stage" key={scope} role="rowgroup">
          {visibleFiles.map((file) => {
            const splitRestore = splitPackages.get(file.path)
            const originalName = splitRestore?.fileName
              ?? splitNameHints.get(file.path)
              ?? (isCheckingSplitPackage(file.path) && isDirectory(file) ? splitPackageNameHint(file.name) : undefined)
            const kind = originalName ? fileKindByName(originalName) : fileKind(file)
            const selected = displayedSelection.has(file.path)
            const directory = isDirectory(file)
            const previewable = isPreviewableFile(file)
            return (
              <div className={`file-row${selected ? ' file-row--selected' : ''}${clipboard?.cutPaths.has(file.path) ? ' file-row--cut' : ''}`}
                role="row" aria-selected={selected} key={file.path} data-selection-path={file.path}
                onContextMenu={(event) => showContextMenu(event, file)}
                onClick={(event) => {
                  if (event.target instanceof Element && event.target.closest('button')) return
                  selectItem(file.path, event)
                  event.currentTarget.querySelector<HTMLButtonElement>('.file-name')?.focus({ preventScroll: true })
                }}>
                <button
                  className={`checkbox${selected ? ' checkbox--checked' : ''}`}
                  type="button"
                  role="checkbox"
                  aria-checked={selected}
                  onClick={(event) => selectItem(file.path, event, true)}
                  aria-label={`${selected ? '取消选择' : '选择'} ${file.name}`}
                >
                  {selected ? <Check size={12} strokeWidth={2.4} /> : null}
                </button>
                <button
                  className="file-name file-name--button"
                  type="button"
                  onClick={(event) => {
                    if (directory && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                      onNavigate(file.path)
                      return
                    }
                    selectItem(file.path, event)
                  }}
                  onDoubleClick={directory ? undefined : (event) => {
                    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) openItem(file)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                      event.preventDefault()
                      if (!event.repeat) openItem(file)
                    }
                  }}
                >
                  <FileTypeIcon kind={kind} />
                  <strong translate="no">{file.name}</strong>
                </button>
                <span role="gridcell">{formatModified(file.modified)}</span>
                <span className="file-cell--size" role="gridcell">{directory ? '-' : formatBytes(file.size)}</span>
                {splitRestore ? (
                  <div className="row-actions" role="gridcell">
                    <button className="row-action" type="button" aria-label={RESTORE_SPLIT_LABEL} title={RESTORE_SPLIT_LABEL}
                      onClick={() => onDownload({ ...file, splitRestore })}>
                      <ArchiveRestore size={15} strokeWidth={1.8} />
                    </button>
                    <button className="row-action" type="button" aria-label={`打开 ${file.name}`} onClick={() => onNavigate(file.path)}>
                      <ChevronRight size={16} strokeWidth={1.8} />
                    </button>
                  </div>
                ) : previewable ? (
                  <div className="row-actions" role="gridcell">
                    <button className="row-action" type="button" aria-label={`预览 ${file.name}`} onClick={() => onPreview(file)}>
                      <Eye size={15} strokeWidth={1.8} />
                    </button>
                    <button className="row-action" type="button" aria-label={`下载 ${file.name}`} onClick={() => onDownload(file)}>
                      <ArrowDownToLine size={15} strokeWidth={1.8} />
                    </button>
                  </div>
                ) : (
                  <button
                    className="row-action"
                    type="button"
                    aria-label={directory ? `打开 ${file.name}` : `下载 ${file.name}`}
                    onClick={() => directory ? onNavigate(file.path) : onDownload(file)}
                  >
                    {directory ? <ChevronRight size={16} strokeWidth={1.8} /> : <ArrowDownToLine size={15} strokeWidth={1.8} />}
                  </button>
                )}
              </div>
            )
          })}
        </div>

        {loading && visibleFiles.length === 0 ? (
          <div className="empty-state">
            <RefreshCw className="icon-spin" size={20} strokeWidth={1.7} />
            <strong>正在读取 Koofr 文件</strong>
            <span>请稍候</span>
          </div>
        ) : null}

        {!loading && error ? (
          <div className="empty-state empty-state--error">
            <FileText size={20} strokeWidth={1.7} />
            <strong>无法显示这个文件夹</strong>
            <span>{error}</span>
            <button className="secondary-button" type="button" onClick={onRefresh}>重试</button>
          </div>
        ) : null}

        {!loading && !error && visibleFiles.length === 0 ? (
          <div className="empty-state">
            <Folder size={20} strokeWidth={1.7} />
            <strong>这个文件夹是空的</strong>
            <span>拖入文件或文件夹以上传，也可以新建文件夹</span>
          </div>
        ) : null}
      </section>
      {properties && (
        <Modal title="属性" actionLabel="关闭" onClose={() => setProperties(null)}>
          <dl className="file-properties">
            <dt>名称</dt><dd translate="no">{properties.name}</dd>
            <dt>文件类型</dt><dd>{isDirectory(properties) ? '文件夹' : properties.contentType || '文件'}</dd>
            <dt>存储位置</dt><dd translate="no">{activeMount?.name}</dd>
            <dt>路径</dt><dd translate="no">{properties.path}</dd>
            <dt>大小</dt><dd>{isDirectory(properties) ? '—' : formatBytes(properties.size)}</dd>
            <dt>修改时间</dt><dd>{formatModified(properties.modified)}</dd>
          </dl>
        </Modal>
      )}
    </main>
  )

  return (
    <>
      {workspace}
      {/* Keep the menu viewport-relative when the workspace uses backdrop-filter or transforms. */}
      {currentMenu && <FileContextMenu x={currentMenu.x} y={currentMenu.y}
        actions={menuActions(currentMenu.files)} onClose={closeContextMenu} />}
    </>
  )
})
