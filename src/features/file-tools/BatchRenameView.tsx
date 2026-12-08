import {
  ArrowRight,
  ArrowUp,
  CaseSensitive,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderTree,
  LoaderCircle,
  Lock,
  RefreshCw,
  Regex,
  ReplaceAll,
  RotateCcw,
  Search,
  TriangleAlert,
} from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { FileTypeIcon } from '../../components/FileTypeIcon'
import { Modal } from '../../components/Modal'
import { commandErrorMessage, koofr } from '../../services/koofr'
import type {
  BatchRenameListing,
  BatchRenameProgress,
  BatchRenameReport,
  BatchRenameRequestItem,
  FileToolsMount,
} from '../../types/fileTools'
import { fileKindByName, pathCrumbs } from '../../utils/format'
import {
  computeBatchRenamePreview,
  DEFAULT_BATCH_RENAME_RULES,
  protectedReasonLabel,
  sortRenameEntries,
  type BatchRenameRules,
  type NumberingPosition,
  type RenameSortOrder,
} from './batchRenameEngine'

type TargetFilter = 'files' | 'all' | 'dirs'
type StatusFilter = 'all' | 'changed' | 'issues'

interface BatchRenameViewProps {
  readonly mounts: readonly FileToolsMount[]
  readonly mountsLoading: boolean
  readonly currentMountId: string
  readonly currentPath: string
  readonly busy: boolean
  readonly renameProgress: BatchRenameProgress | null
  readonly globalError?: string
  readonly globalNotice?: string
  readonly onExecuteRename: (
    mountId: string,
    parentPath: string,
    items: readonly BatchRenameRequestItem[],
  ) => Promise<BatchRenameReport | null>
  readonly onCancelRename: () => void
  readonly canOpenInFiles?: (mountId: string) => boolean
  readonly onOpenInFiles?: (mountId: string, path: string, directory: boolean) => void
}

export function BatchRenameView({
  mounts,
  mountsLoading,
  currentMountId,
  currentPath,
  busy,
  renameProgress,
  globalError,
  globalNotice,
  onExecuteRename,
  onCancelRename,
  canOpenInFiles,
  onOpenInFiles,
}: BatchRenameViewProps) {
  const onlineMounts = useMemo(() => mounts.filter((mount) => mount.online), [mounts])

  const initialTarget = useMemo(() => {
    const currentOnline = onlineMounts.find((mount) => mount.id === currentMountId)
    if (currentOnline) {
      return { mountId: currentOnline.id, path: currentPath || '/' }
    }
    return { mountId: onlineMounts[0]?.id ?? currentMountId ?? '', path: '/' }
  }, [currentMountId, currentPath, onlineMounts])

  const [targetMountId, setTargetMountId] = useState(initialTarget.mountId)
  const [targetPath, setTargetPath] = useState(initialTarget.path)
  const initializedLocationRef = useRef(Boolean(initialTarget.mountId && onlineMounts.length > 0))

  useEffect(() => {
    if (initializedLocationRef.current || onlineMounts.length === 0) return
    initializedLocationRef.current = true
    setTargetMountId(initialTarget.mountId)
    setTargetPath(initialTarget.path)
  }, [initialTarget.mountId, initialTarget.path, onlineMounts.length])

  const [listing, setListing] = useState<BatchRenameListing | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const requestSeqRef = useRef(0)

  const [rules, setRules] = useState<BatchRenameRules>(DEFAULT_BATCH_RENAME_RULES)
  const [targetFilter, setTargetFilter] = useState<TargetFilter>('files')
  const [sortOrder, setSortOrder] = useState<RenameSortOrder>('nameAsc')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const deferredSearch = useDeferredValue(searchQuery)

  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set())
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [report, setReport] = useState<BatchRenameReport | null>(null)
  const [reportDetailsOpen, setReportDetailsOpen] = useState(false)

  // Folder browser modal state
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerPath, setPickerPath] = useState('/')
  const [pickerListing, setPickerListing] = useState<BatchRenameListing | null>(null)
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerError, setPickerError] = useState('')
  const pickerSeqRef = useRef(0)

  const masterCheckboxRef = useRef<HTMLInputElement>(null)

  const loadFolder = useCallback(async (mountId: string, path: string, refresh: boolean) => {
    if (!mountId) return
    const seq = ++requestSeqRef.current
    setLoading(true)
    setLoadError('')
    try {
      const next = await koofr.fileToolsRenameList(mountId, path, refresh)
      if (requestSeqRef.current !== seq) return
      setListing(next)
      // Default-select all non-protected entries matching the current target filter.
      setSelectedPaths(
        new Set(
          next.entries
            .filter((entry) => entry.protectedReason === null)
            .map((entry) => entry.path),
        ),
      )
    } catch (err) {
      if (requestSeqRef.current !== seq) return
      setListing(null)
      setLoadError(commandErrorMessage(err, '无法读取目录内容。'))
    } finally {
      if (requestSeqRef.current === seq) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!targetMountId) return
    const isOnline = onlineMounts.some((mount) => mount.id === targetMountId)
    if (onlineMounts.length > 0 && !isOnline) return
    void loadFolder(targetMountId, targetPath, false)
  }, [loadFolder, onlineMounts, targetMountId, targetPath])

  const loadPickerFolder = useCallback(async (mountId: string, path: string) => {
    if (!mountId) return
    const seq = ++pickerSeqRef.current
    setPickerLoading(true)
    setPickerError('')
    try {
      const next = await koofr.fileToolsRenameList(mountId, path, false)
      if (pickerSeqRef.current !== seq) return
      setPickerListing(next)
    } catch (err) {
      if (pickerSeqRef.current !== seq) return
      setPickerError(commandErrorMessage(err, '无法读取文件夹内容。'))
    } finally {
      if (pickerSeqRef.current === seq) {
        setPickerLoading(false)
      }
    }
  }, [])

  const openPicker = () => {
    setPickerPath(targetPath)
    setPickerOpen(true)
    void loadPickerFolder(targetMountId, targetPath)
  }

  const navigatePicker = (nextPath: string) => {
    setPickerPath(nextPath)
    void loadPickerFolder(targetMountId, nextPath)
  }

  const applyPickerSelection = () => {
    setReport(null)
    setTargetPath(pickerPath)
    setPickerOpen(false)
  }

  const changeMount = (nextMountId: string) => {
    setReport(null)
    setTargetMountId(nextMountId)
    setTargetPath('/')
  }

  const navigateToPath = (nextPath: string) => {
    setReport(null)
    setTargetPath(nextPath)
  }

  const goUp = () => {
    if (targetPath === '/') return
    const idx = targetPath.lastIndexOf('/')
    navigateToPath(idx <= 0 ? '/' : targetPath.slice(0, idx))
  }

  const entriesMatchingTargetAndSearch = useMemo(() => {
    if (!listing) return []
    const needle = deferredSearch.trim().toLocaleLowerCase('zh-CN')
    const filtered = listing.entries.filter((entry) => {
      if (targetFilter === 'files' && entry.directory) return false
      if (targetFilter === 'dirs' && !entry.directory) return false
      if (needle && !entry.name.toLocaleLowerCase('zh-CN').includes(needle)) return false
      return true
    })
    return sortRenameEntries(filtered, sortOrder)
  }, [deferredSearch, listing, sortOrder, targetFilter])

  const preview = useMemo(() => computeBatchRenamePreview({
    allEntries: listing?.entries ?? [],
    visibleEntries: entriesMatchingTargetAndSearch,
    selectedPaths,
    parentPath: targetPath,
    rules,
  }), [entriesMatchingTargetAndSearch, listing?.entries, rules, selectedPaths, targetPath])

  const displayedRows = useMemo(() => {
    if (statusFilter === 'all') return preview.rows
    if (statusFilter === 'changed') {
      return preview.rows.filter((row) => row.status === 'renamed')
    }
    return preview.rows.filter((row) => row.status === 'conflict' || row.status === 'invalid')
  }, [preview.rows, statusFilter])

  const selectableDisplayedRows = useMemo(
    () => displayedRows.filter((row) => row.entry.protectedReason === null),
    [displayedRows],
  )

  const selectedDisplayedCount = useMemo(
    () => selectableDisplayedRows.filter((row) => row.selected).length,
    [selectableDisplayedRows],
  )

  const allDisplayedSelected = selectableDisplayedRows.length > 0
    && selectedDisplayedCount === selectableDisplayedRows.length
  const someDisplayedSelected = selectedDisplayedCount > 0 && !allDisplayedSelected

  useEffect(() => {
    if (masterCheckboxRef.current) {
      masterCheckboxRef.current.indeterminate = someDisplayedSelected
    }
  }, [someDisplayedSelected])

  const toggleAllDisplayed = (checked: boolean) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev)
      for (const row of selectableDisplayedRows) {
        if (checked) {
          next.add(row.entry.path)
        } else {
          next.delete(row.entry.path)
        }
      }
      return next
    })
  }

  const toggleOne = (path: string, checked: boolean) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev)
      if (checked) next.add(path)
      else next.delete(path)
      return next
    })
  }

  const updateRule = <K extends keyof BatchRenameRules>(key: K, value: BatchRenameRules[K]) => {
    setRules((prev) => ({ ...prev, [key]: value }))
  }

  const resetRules = () => {
    setRules(DEFAULT_BATCH_RENAME_RULES)
  }

  const changedRows = useMemo(
    () => preview.rows.filter((row) => row.status === 'renamed'),
    [preview.rows],
  )

  const handleConfirmExecute = async () => {
    if (!preview.canSubmit || !listing || listing.folderProtectedReason !== null) return
    setConfirmOpen(false)
    const items: BatchRenameRequestItem[] = changedRows.map((row) => ({
      oldPath: row.entry.path,
      newName: row.newName,
      expectedModified: row.entry.modified,
    }))
    const result = await onExecuteRename(targetMountId, targetPath, items)
    if (result) {
      setReport(result)
      setReportDetailsOpen(result.failed > 0)
      await loadFolder(targetMountId, targetPath, true)
    }
  }

  const crumbs = useMemo(() => pathCrumbs(targetPath), [targetPath])
  const pickerCrumbs = useMemo(() => pathCrumbs(pickerPath), [pickerPath])
  const currentMountName = onlineMounts.find((m) => m.id === targetMountId)?.name ?? targetMountId
  const folderProtected = listing?.folderProtectedReason != null
  const controlsDisabled = busy || loading || renameProgress !== null
  const issueCount = preview.conflictCount + preview.invalidCount
  const openable = Boolean(targetMountId && onOpenInFiles && canOpenInFiles?.(targetMountId))

  const pickerFolders = useMemo(
    () => (pickerListing?.entries ?? [])
      .filter((entry) => entry.directory)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true })),
    [pickerListing?.entries],
  )

  if (mountsLoading && onlineMounts.length === 0) {
    return (
      <div className="ft-rename-shell">
        <div className="workspace__topbar ft-topbar">
          <div className="ft-topbar__left">
            <h1 className="ft-topbar__title">批量重命名</h1>
          </div>
        </div>
        <div className="ft-body ft-body--rename">
          <div className="ft-mounts-empty" role="status">
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            <span>正在读取存储位置…</span>
          </div>
        </div>
      </div>
    )
  }

  if (onlineMounts.length === 0) {
    return (
      <div className="ft-rename-shell">
        <div className="workspace__topbar ft-topbar">
          <div className="ft-topbar__left">
            <h1 className="ft-topbar__title">批量重命名</h1>
          </div>
        </div>
        <div className="ft-body ft-body--rename">
          <div className="empty-state ft-empty-compact">
            <span className="ft-empty-icon" aria-hidden="true">
              <FolderTree size={22} strokeWidth={1.7} />
            </span>
            <h2>没有可用的存储位置</h2>
            <p>当前没有在线存储位置可用于重命名。</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="ft-rename-shell">
      <div className="workspace__topbar ft-topbar ft-topbar--rename">
        <h1 className="ft-topbar__title">批量重命名</h1>

        <div className="ft-rename-location__left">
          <select
            className="mount-select"
            aria-label="选择存储位置"
            value={targetMountId}
            disabled={controlsDisabled}
            onChange={(event) => changeMount(event.currentTarget.value)}
          >
            {onlineMounts.map((mount) => (
              <option key={mount.id} value={mount.id} translate="no">
                {mount.name}
              </option>
            ))}
          </select>

          <button
            className="icon-button icon-button--bordered"
            type="button"
            aria-label="上一级"
            title="上一级"
            disabled={controlsDisabled || targetPath === '/'}
            onClick={goUp}
          >
            <ArrowUp size={15} strokeWidth={1.85} />
          </button>

          <nav className="breadcrumb ft-breadcrumb" aria-label="当前目录路径">
            <button
              type="button"
              disabled={controlsDisabled || targetPath === '/'}
              onClick={() => navigateToPath('/')}
            >
              根目录
            </button>
            {crumbs.map((crumb, index) => (
              <span className="breadcrumb__segment" key={crumb.path}>
                <span>/</span>
                <button
                  type="button"
                  translate="no"
                  disabled={controlsDisabled || index === crumbs.length - 1}
                  onClick={() => navigateToPath(crumb.path)}
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </nav>
        </div>

        <div className="ft-rename-location__right">
          <button
            className="secondary-button"
            type="button"
            disabled={controlsDisabled}
            onClick={openPicker}
          >
            <FolderTree size={14} strokeWidth={1.85} aria-hidden="true" />
            <span>浏览目录</span>
          </button>
          <button
            className="icon-button icon-button--bordered"
            type="button"
            aria-label="刷新目录"
            title="刷新目录"
            disabled={controlsDisabled}
            onClick={() => void loadFolder(targetMountId, targetPath, true)}
          >
            <RefreshCw className={loading ? 'icon-spin' : ''} size={14} strokeWidth={1.85} />
          </button>
          {openable && onOpenInFiles ? (
            <button
              className="icon-button icon-button--bordered"
              type="button"
              aria-label="在我的文件中定位"
              title="在我的文件中定位"
              disabled={controlsDisabled}
              onClick={() => onOpenInFiles(targetMountId, targetPath, true)}
            >
              <FolderOpen size={14} strokeWidth={1.85} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="ft-body ft-body--rename">
        {globalError ? <div className="notice notice--error ft-notice" role="alert">{globalError}</div> : null}
        {globalNotice ? <div className="notice notice--info ft-notice" role="status">{globalNotice}</div> : null}

        {loadError ? (
          <div className="notice notice--error ft-notice" role="alert">
            {loadError}
          </div>
        ) : null}

        {folderProtected && listing?.folderProtectedReason ? (
          <div className="ft-scope-warning" role="status">
            <Lock size={14} aria-hidden="true" />
            <span>{protectedReasonLabel(listing.folderProtectedReason)}</span>
          </div>
        ) : null}

      <div className="ft-rename-rules">
        <div className="ft-rename-rules__head">
          <div className="ft-rename-rules__title">
            <h2>重命名规则</h2>
            <label className="ft-inline-check">
              <input
                type="checkbox"
                checked={rules.keepExtension}
                disabled={renameProgress !== null}
                onChange={(event) => updateRule('keepExtension', event.currentTarget.checked)}
              />
              <span>保留扩展名</span>
            </label>
          </div>
          <button
            className="button button--subtle ft-compact-btn"
            type="button"
            disabled={renameProgress !== null}
            onClick={resetRules}
          >
            <RotateCcw size={13} strokeWidth={1.85} aria-hidden="true" />
            <span>重置规则</span>
          </button>
        </div>

        <div className="ft-rename-rules__grid">
          <div className="ft-rule-row">
            <label className="ft-rule-field">
              <span>查找</span>
              <input
                type="text"
                value={rules.find}
                disabled={renameProgress !== null}
                onChange={(event) => updateRule('find', event.currentTarget.value)}
                placeholder={rules.useRegex ? '输入正则表达式，例如 ^IMG_(\\d+)' : '输入要查找的文本'}
              />
            </label>

            <label className="ft-rule-field">
              <span>替换为</span>
              <input
                type="text"
                value={rules.replace}
                disabled={renameProgress !== null}
                onChange={(event) => updateRule('replace', event.currentTarget.value)}
                placeholder={rules.useRegex ? '支持 $1 分组引用（留空则删除匹配）' : '替换后的文本（留空则删除匹配）'}
              />
            </label>

            <div className="ft-rule-toggles" role="group" aria-label="查找选项">
              <button
                type="button"
                className={`ft-toggle-chip${rules.useRegex ? ' ft-toggle-chip--active' : ''}`}
                aria-pressed={rules.useRegex}
                title="启用正则表达式"
                disabled={renameProgress !== null}
                onClick={() => updateRule('useRegex', !rules.useRegex)}
              >
                <Regex size={13} aria-hidden="true" />
                <span>正则</span>
              </button>
              <button
                type="button"
                className={`ft-toggle-chip${rules.caseSensitive ? ' ft-toggle-chip--active' : ''}`}
                aria-pressed={rules.caseSensitive}
                title="区分大小写"
                disabled={renameProgress !== null}
                onClick={() => updateRule('caseSensitive', !rules.caseSensitive)}
              >
                <CaseSensitive size={14} aria-hidden="true" />
                <span>区分大小写</span>
              </button>
              <button
                type="button"
                className={`ft-toggle-chip${rules.replaceAll ? ' ft-toggle-chip--active' : ''}`}
                aria-pressed={rules.replaceAll}
                title="替换全部匹配项"
                disabled={renameProgress !== null}
                onClick={() => updateRule('replaceAll', !rules.replaceAll)}
              >
                <ReplaceAll size={13} aria-hidden="true" />
                <span>全部替换</span>
              </button>
            </div>
          </div>

          {preview.regexError ? (
            <div className="ft-rule-error" role="alert">
              <TriangleAlert size={13} aria-hidden="true" />
              <span>正则表达式无效：<span translate="no">{preview.regexError}</span></span>
            </div>
          ) : null}

          <div className="ft-rule-row ft-rule-row--affix">
            <label className="ft-rule-field">
              <span>添加前缀</span>
              <input
                type="text"
                value={rules.prefix}
                disabled={renameProgress !== null}
                onChange={(event) => updateRule('prefix', event.currentTarget.value)}
                placeholder="例如 2026_"
              />
            </label>

            <label className="ft-rule-field">
              <span>添加后缀</span>
              <input
                type="text"
                value={rules.suffix}
                disabled={renameProgress !== null}
                onChange={(event) => updateRule('suffix', event.currentTarget.value)}
                placeholder="例如 _final"
              />
            </label>
          </div>

          <div className="ft-rule-row ft-rule-row--numbering">
            <label className="ft-inline-check ft-inline-check--strong">
              <input
                type="checkbox"
                checked={rules.numberingEnabled}
                disabled={renameProgress !== null}
                onChange={(event) => updateRule('numberingEnabled', event.currentTarget.checked)}
              />
              <span>启用序号递增</span>
            </label>

            {rules.numberingEnabled ? (
              <div className="ft-numbering-controls">
                <label className="ft-mini-field">
                  <span>位置</span>
                  <select
                    value={rules.numberingPosition}
                    disabled={renameProgress !== null}
                    onChange={(event) =>
                      updateRule('numberingPosition', event.currentTarget.value as NumberingPosition)}
                  >
                    <option value="append">名称后</option>
                    <option value="prepend">名称前</option>
                    <option value="replace">替换名称</option>
                  </select>
                </label>
                <label className="ft-mini-field ft-mini-field--num">
                  <span>起始</span>
                  <input
                    type="number"
                    value={rules.numberingStart}
                    disabled={renameProgress !== null}
                    onChange={(event) => updateRule('numberingStart', Number(event.currentTarget.value))}
                  />
                </label>
                <label className="ft-mini-field ft-mini-field--num">
                  <span>步长</span>
                  <input
                    type="number"
                    value={rules.numberingStep}
                    disabled={renameProgress !== null}
                    onChange={(event) => updateRule('numberingStep', Number(event.currentTarget.value))}
                  />
                </label>
                <label className="ft-mini-field">
                  <span>位数</span>
                  <select
                    value={rules.numberingDigits}
                    disabled={renameProgress !== null}
                    onChange={(event) => updateRule('numberingDigits', Number(event.currentTarget.value))}
                  >
                    <option value={1}>1 位</option>
                    <option value={2}>2 位</option>
                    <option value={3}>3 位</option>
                    <option value={4}>4 位</option>
                  </select>
                </label>
                {rules.numberingPosition !== 'replace' ? (
                  <label className="ft-mini-field ft-mini-field--sep">
                    <span>分隔符</span>
                    <input
                      type="text"
                      value={rules.numberingSeparator}
                      maxLength={8}
                      disabled={renameProgress !== null}
                      onChange={(event) => updateRule('numberingSeparator', event.currentTarget.value)}
                    />
                  </label>
                ) : null}
              </div>
            ) : (
              <span className="ft-numbering-hint">按当前列表顺序为已勾选项目自动编号</span>
            )}
          </div>
        </div>
      </div>

      {renameProgress ? (
        <div className="ft-verify-banner" role="status">
          <LoaderCircle size={16} className="spin" aria-hidden="true" />
          <div className="ft-verify-banner__copy">
            <strong>正在提交云端批量重命名…</strong>
            <span>
              已完成 {renameProgress.completed} / {renameProgress.total} 项
            </span>
          </div>
          <button
            className="secondary-button ft-compact-btn"
            type="button"
            onClick={onCancelRename}
          >
            取消
          </button>
        </div>
      ) : null}

      {report ? (
        <div
          className={`ft-rename-report${report.failed > 0 ? ' ft-rename-report--warn' : ''}`}
          role="status"
        >
          <div className="ft-rename-report__summary">
            <span>
              最近提交结果：成功 <strong>{report.renamed}</strong> 项
              {report.skipped > 0 ? `，跳过 ${report.skipped} 项` : ''}
              {report.failed > 0 ? `，失败 ${report.failed} 项` : ''}
              {report.cancelled > 0 ? `，已取消 ${report.cancelled} 项` : ''}
            </span>
            {report.failed > 0 ? (
              <button
                type="button"
                className="button button--subtle ft-compact-btn"
                onClick={() => setReportDetailsOpen((open) => !open)}
              >
                {reportDetailsOpen ? '收起失败明细' : '查看失败明细'}
              </button>
            ) : null}
          </div>
          {reportDetailsOpen && report.failed > 0 ? (
            <ul className="ft-rename-report__list">
              {report.items
                .filter((item) => item.status === 'failed')
                .map((item) => (
                  <li key={item.oldPath}>
                    <code translate="no">{item.oldPath}</code>
                    <span>→</span>
                    <code translate="no">{item.newPath}</code>
                    <span className="ft-rename-report__err">
                      {item.errorMessage ?? '重命名失败'}
                      {item.recoveryPaths.length > 0 ? (
                        <>
                          {' · '}
                          <span>请核对云端位置</span>
                          {' '}
                          <code translate="no">{item.recoveryPaths.join(' / ')}</code>
                        </>
                      ) : null}
                    </span>
                  </li>
                ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="ft-toolbar">
        <div className="ft-toolbar__left">
          <select
            className="mount-select ft-inline-select"
            aria-label="应用对象"
            value={targetFilter}
            onChange={(event) => setTargetFilter(event.currentTarget.value as TargetFilter)}
          >
            <option value="files">仅文件</option>
            <option value="all">全部项目</option>
            <option value="dirs">仅文件夹</option>
          </select>

          <div className="ft-filter-chips" role="group" aria-label="按预览状态筛选">
            <button
              type="button"
              className={`sync-filter-chip${statusFilter === 'all' ? ' sync-filter-chip--active' : ''}`}
              onClick={() => setStatusFilter('all')}
            >
              全部 <span>{preview.rows.length}</span>
            </button>
            <button
              type="button"
              className={`sync-filter-chip${statusFilter === 'changed' ? ' sync-filter-chip--active' : ''}`}
              onClick={() => setStatusFilter('changed')}
            >
              有变化 <span>{preview.changedCount}</span>
            </button>
            {issueCount > 0 ? (
              <button
                type="button"
                className={`sync-filter-chip sync-filter-chip--warning${statusFilter === 'issues' ? ' sync-filter-chip--active' : ''}`}
                onClick={() => setStatusFilter('issues')}
              >
                异常/冲突 <span>{issueCount}</span>
              </button>
            ) : null}
          </div>
        </div>

        <div className="ft-toolbar__right">
          <select
            className="mount-select ft-inline-select"
            aria-label="排序方式"
            value={sortOrder}
            onChange={(event) => setSortOrder(event.currentTarget.value as RenameSortOrder)}
          >
            <option value="nameAsc">按名称 (A→Z)</option>
            <option value="nameDesc">按名称 (Z→A)</option>
            <option value="modifiedAsc">修改时间 (从早到晚)</option>
            <option value="modifiedDesc">修改时间 (从晚到早)</option>
            <option value="sizeDesc">大小 (从大到小)</option>
            <option value="sizeAsc">大小 (从小到大)</option>
          </select>

          <label className="search-box ft-search">
            <Search size={14} strokeWidth={1.8} />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.currentTarget.value)}
              placeholder="筛选名称"
              aria-label="筛选名称"
            />
          </label>
        </div>
      </div>

      {loading && !listing ? (
        <div className="ft-inline-loading" role="status">
          <LoaderCircle size={15} className="spin" aria-hidden="true" />
          <span>正在加载目录内容…</span>
        </div>
      ) : displayedRows.length === 0 ? (
        <div className="empty-state ft-empty-compact">
          <span className="ft-empty-icon" aria-hidden="true">
            <Folder size={22} strokeWidth={1.7} />
          </span>
          <h2>{listing?.entries.length === 0 ? '这个文件夹是空的' : '没有符合条件的项目'}</h2>
          <p>
            {listing?.entries.length === 0
              ? '请选择其他包含文件或子文件夹的目录。'
              : '尝试切换对象筛选、状态筛选或清空搜索关键字。'}
          </p>
        </div>
      ) : (
        <div className="ft-table" role="table" aria-label="批量重命名预览">
          <div className="ft-table__head ft-rename-grid" role="row">
            <label className="ft-rename-check-cell">
              <input
                ref={masterCheckboxRef}
                type="checkbox"
                aria-label="全选当前预览项目"
                checked={allDisplayedSelected}
                disabled={selectableDisplayedRows.length === 0 || renameProgress !== null}
                onChange={(event) => toggleAllDisplayed(event.currentTarget.checked)}
              />
            </label>
            <span role="columnheader">原名称</span>
            <span aria-hidden="true" />
            <span role="columnheader">新名称预览</span>
            <span className="ft-align-right" role="columnheader">状态</span>
          </div>

          <div className="ft-table__body" role="rowgroup">
            {displayedRows.map((row) => {
              const isProtected = row.entry.protectedReason !== null
              const kind = row.entry.directory ? 'folder' : fileKindByName(row.entry.name)
              const hasProblem = row.status === 'conflict' || row.status === 'invalid'
              return (
                <div
                  className={`ft-table__row ft-rename-grid${hasProblem ? ' ft-rename-row--problem' : ''}`}
                  key={row.entry.path}
                  role="row"
                >
                  <label className="ft-rename-check-cell">
                    <input
                      type="checkbox"
                      aria-label={`选择 ${row.entry.name}`}
                      checked={row.selected && !isProtected}
                      disabled={isProtected || renameProgress !== null}
                      onChange={(event) => toggleOne(row.entry.path, event.currentTarget.checked)}
                    />
                  </label>

                  <div className="ft-entry-cell" role="cell">
                    <FileTypeIcon kind={kind} />
                    <div className="ft-entry-cell__text">
                      <span className="ft-entry-name" translate="no" title={row.entry.name}>
                        {row.entry.name}
                      </span>
                    </div>
                  </div>

                  <div className="ft-rename-arrow" role="cell" aria-hidden="true">
                    <ArrowRight size={14} strokeWidth={1.8} />
                  </div>

                  <div className="ft-rename-new-cell" role="cell">
                    <span
                      className={`ft-rename-new${row.status === 'renamed' ? ' ft-rename-new--changed' : ''}${hasProblem ? ' ft-rename-new--error' : ''}`}
                      translate="no"
                      title={row.newName}
                    >
                      {row.newName || '—'}
                    </span>
                    {row.reason ? (
                      <span className="ft-rename-hint ft-rename-hint--error">{row.reason}</span>
                    ) : row.windowsWarning ? (
                      <span className="ft-rename-hint ft-rename-hint--warn">{row.windowsWarning}</span>
                    ) : null}
                  </div>

                  <div className="ft-actions-cell" role="cell">
                    {row.status === 'renamed' ? (
                      <span className="ft-pill ft-pill--accent">
                        <Check size={11} strokeWidth={2.4} aria-hidden="true" />
                        将重命名
                      </span>
                    ) : row.status === 'conflict' ? (
                      <span className="ft-pill ft-pill--error">冲突</span>
                    ) : row.status === 'invalid' ? (
                      <span className="ft-pill ft-pill--error">无效</span>
                    ) : row.status === 'protected' ? (
                      <span className="ft-pill ft-pill--muted">
                        <Lock size={11} aria-hidden="true" />
                        受保护
                      </span>
                    ) : (
                      <span className="ft-pill ft-pill--muted">无变化</span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
      </div>

      <div className="ft-rename-dock">
        <div className="ft-rename-dock__meta">
          <span>已选 {preview.selectedCount} / {preview.rows.length} 项</span>
          <span>·</span>
          <strong>将重命名 {preview.changedCount} 项</strong>
          {issueCount > 0 ? (
            <>
              <span>·</span>
              <span className="ft-rename-dock__err">存在 {issueCount} 项冲突或无效名称</span>
            </>
          ) : null}
        </div>

        <button
          className="primary-button"
          type="button"
          disabled={!preview.canSubmit || folderProtected || controlsDisabled}
          onClick={() => setConfirmOpen(true)}
        >
          提交批量重命名 ({preview.changedCount})
        </button>
      </div>

      {confirmOpen ? (
        <Modal
          title="确认批量重命名？"
          actionLabel="开始重命名"
          secondaryActionLabel="取消"
          onClose={() => setConfirmOpen(false)}
          onSecondaryAction={() => setConfirmOpen(false)}
          onAction={() => void handleConfirmExecute()}
        >
          <div className="ft-confirm-modal">
            <p className="ft-confirm-modal__note">
              将在 <strong translate="no">{currentMountName} · {targetPath}</strong> 中重命名 <strong>{changedRows.length}</strong> 个项目：
            </p>
            <ul className="ft-rename-preview-sample">
              {changedRows.slice(0, 6).map((row) => (
                <li key={row.entry.path}>
                  <span translate="no">{row.entry.name}</span>
                  <ArrowRight size={12} aria-hidden="true" />
                  <strong translate="no">{row.newName}</strong>
                </li>
              ))}
              {changedRows.length > 6 ? (
                <li className="ft-rename-preview-more">等共 {changedRows.length} 项</li>
              ) : null}
            </ul>
            <p className="ft-confirm-modal__note">
              提交前会再次校验云端目录与同名冲突；互相交换或大小写变更会安全分步执行。
            </p>
          </div>
        </Modal>
      ) : null}

      {pickerOpen ? (
        <Modal
          title="选择云端目录"
          actionLabel="选择此目录"
          actionDisabled={pickerLoading || Boolean(pickerError)}
          secondaryActionLabel="取消"
          onClose={() => setPickerOpen(false)}
          onSecondaryAction={() => setPickerOpen(false)}
          onAction={applyPickerSelection}
        >
          <div className="move-dialog__browser">
            <div className="move-dialog__nav">
              <span className="move-dialog__breadcrumbs">
                <span>/</span>
                <button
                  type="button"
                  disabled={pickerPath === '/' || pickerLoading}
                  onClick={() => navigatePicker('/')}
                >
                  根目录
                </button>
                {pickerCrumbs.map((crumb) => (
                  <span key={crumb.path}>
                    <span>/</span>
                    <button
                      translate="no"
                      type="button"
                      disabled={crumb.path === pickerPath || pickerLoading}
                      onClick={() => navigatePicker(crumb.path)}
                    >
                      {crumb.label}
                    </button>
                  </span>
                ))}
              </span>
            </div>

            <div className="move-dialog__current">
              当前目录：<strong><bdi translate="no">{currentMountName}</bdi> / {pickerCrumbs.length > 0 ? <bdi translate="no">{pickerCrumbs.map((c) => c.label).join(' / ')}</bdi> : '根目录'}</strong>
            </div>

            {pickerLoading ? (
              <div className="move-dialog__status">
                <RefreshCw className="icon-spin" size={20} />
                <span>正在加载…</span>
              </div>
            ) : pickerError ? (
              <div className="move-dialog__status move-dialog__status--error">
                <span>{pickerError}</span>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => void loadPickerFolder(targetMountId, pickerPath)}
                >
                  重试
                </button>
              </div>
            ) : pickerFolders.length === 0 ? (
              <div className="move-dialog__status move-dialog__status--muted">
                <span>此文件夹没有子文件夹</span>
              </div>
            ) : (
              <div className="move-dialog__folder-list">
                {pickerFolders.map((folder) => (
                  <button
                    key={folder.path}
                    translate="no"
                    type="button"
                    className="move-dialog__folder-row"
                    disabled={folder.protectedReason === 'vault'}
                    onClick={() => navigatePicker(folder.path)}
                    title={folder.name}
                  >
                    <Folder size={18} />
                    <span>{folder.name}</span>
                    <ChevronRight size={16} />
                  </button>
                ))}
              </div>
            )}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
