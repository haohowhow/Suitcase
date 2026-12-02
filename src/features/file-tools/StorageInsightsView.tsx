import {
  ArrowRight,
  CheckCircle2,
  FolderOpen,
  HardDrive,
  Layers,
  LoaderCircle,
  Lock,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileTypeIcon } from '../../components/FileTypeIcon'
import { commandErrorMessage } from '../../services/koofr'
import type {
  FileCategory,
  FileToolsEntry,
  FileToolsInsightsPage,
  FileToolsInsightsQuery,
  FileToolsResults,
  InsightsSort,
} from '../../types/fileTools'
import { fileKindByName, formatBytes, formatModified } from '../../utils/format'
import {
  entryBasename,
  entryKey,
  entryParentPath,
  FILE_CATEGORY_META,
  formatColdAge,
  formatSharePercent,
  type FileToolsRemoval,
  type FileToolsSummary,
} from './fileToolsHelpers'

const PAGE_SIZE = 50
const MIB = 1024 * 1024
const GIB = 1024 * MIB

export type InsightsTab = 'largest' | 'types' | 'cold'

interface ExtraPageCache {
  readonly scanGeneration: number
  readonly items: readonly FileToolsEntry[]
  readonly hasMore: boolean
}

const SIZE_THRESHOLDS: ReadonlyArray<{ readonly label: string; readonly minSize: number }> = [
  { label: '全部', minSize: 0 },
  { label: '≥ 10 MB', minSize: 10 * MIB },
  { label: '≥ 100 MB', minSize: 100 * MIB },
  { label: '≥ 500 MB', minSize: 500 * MIB },
  { label: '≥ 1 GB', minSize: GIB },
]

const COLD_DAY_THRESHOLDS: ReadonlyArray<{ readonly label: string; readonly days: number }> = [
  { label: '90 天', days: 90 },
  { label: '180 天', days: 180 },
  { label: '1 年', days: 365 },
  { label: '2 年', days: 730 },
]

const COLD_SIZE_THRESHOLDS: ReadonlyArray<{ readonly label: string; readonly minSize: number }> = [
  { label: '全部', minSize: 0 },
  { label: '≥ 10 MB', minSize: 10 * MIB },
  { label: '≥ 100 MB', minSize: 100 * MIB },
]

interface StorageInsightsViewProps {
  readonly results: FileToolsResults
  readonly summary: FileToolsSummary
  readonly scanGeneration: number
  readonly activeTab: InsightsTab
  readonly onTabChange: (tab: InsightsTab) => void
  readonly busy: boolean
  readonly onQueryFiles: (query: FileToolsInsightsQuery) => Promise<FileToolsInsightsPage | null>
  readonly onRemoveFile: (removal: FileToolsRemoval) => void
  readonly canOpenInFiles?: (mountId: string) => boolean
  readonly onOpenInFiles?: (mountId: string, path: string, directory: boolean) => void
}

export function StorageInsightsView({
  results,
  summary,
  scanGeneration,
  activeTab,
  onTabChange,
  busy,
  onQueryFiles,
  onRemoveFile,
  canOpenInFiles,
  onOpenInFiles,
}: StorageInsightsViewProps) {

  // Large files filters
  const [largeMinSize, setLargeMinSize] = useState(0)
  const [largeCategory, setLargeCategory] = useState<FileCategory | null>(null)
  const [largeScope, setLargeScope] = useState<number | null>(null)
  const [largeQuery, setLargeQuery] = useState('')
  const deferredLargeQuery = useDeferredValue(largeQuery)
  const [largePage, setLargePage] = useState<FileToolsInsightsPage | null>(null)
  const [extraLarge, setExtraLarge] = useState<ExtraPageCache | null>(null)
  const [largeLoading, setLargeLoading] = useState(false)
  const [largeError, setLargeError] = useState('')
  const [largeRetryNonce, setLargeRetryNonce] = useState(0)
  const largeQueryVersion = useRef(0)

  // Types distribution sort
  const [typesSort, setTypesSort] = useState<'bytes' | 'files'>('bytes')

  // Cold data filters
  const [coldDays, setColdDays] = useState(180)
  const [coldMinSize, setColdMinSize] = useState(0)
  const [coldScope, setColdScope] = useState<number | null>(null)
  const [coldSort, setColdSort] = useState<InsightsSort>('sizeDesc')
  const [coldQuery, setColdQuery] = useState('')
  const deferredColdQuery = useDeferredValue(coldQuery)
  const [coldPage, setColdPage] = useState<FileToolsInsightsPage | null>(null)
  const [extraCold, setExtraCold] = useState<ExtraPageCache | null>(null)
  const [coldLoading, setColdLoading] = useState(false)
  const [coldError, setColdError] = useState('')
  const [coldRetryNonce, setColdRetryNonce] = useState(0)
  const coldQueryVersion = useRef(0)

  const mountName = (entry: FileToolsEntry) => results.mounts[entry.id.scope]?.name ?? ''
  const mountIdFor = (entry: FileToolsEntry) => results.mounts[entry.id.scope]?.id ?? ''

  // Reset scope filter if no longer valid after a new scan.
  const effectiveLargeScope = largeScope !== null && largeScope < results.mounts.length ? largeScope : null
  const effectiveColdScope = coldScope !== null && coldScope < results.mounts.length ? coldScope : null

  const initialLargest = results.insights.initialLargest ?? null
  const initialCold = results.insights.initialCold ?? null

  const isDefaultLarge = largeMinSize === 0
    && largeCategory === null
    && effectiveLargeScope === null
    && deferredLargeQuery.trim() === ''
  const isDefaultCold = coldDays === 180
    && coldMinSize === 0
    && effectiveColdScope === null
    && coldSort === 'sizeDesc'
    && deferredColdQuery.trim() === ''

  const useInstantLarge = isDefaultLarge && initialLargest !== null
  const useInstantCold = isDefaultCold && initialCold !== null

  useLayoutEffect(() => {
    const version = ++largeQueryVersion.current
    const invalidate = () => { ++largeQueryVersion.current }
    setExtraLarge(null)
    setLargePage(null)
    if (activeTab !== 'largest') return invalidate
    if (useInstantLarge) {
      setLargeError('')
      setLargeLoading(false)
      return invalidate
    }
    setLargeError('')
    setLargeLoading(true)
    void onQueryFiles({
      mode: 'largest',
      minSize: largeMinSize,
      category: largeCategory,
      mountScope: effectiveLargeScope,
      search: deferredLargeQuery.trim() || undefined,
      sort: 'sizeDesc',
      offset: 0,
      limit: PAGE_SIZE,
    }).then((page) => {
      if (largeQueryVersion.current === version && page) setLargePage(page)
    }).catch((failure: unknown) => {
      if (largeQueryVersion.current === version) {
        setLargePage(null)
        setLargeError(commandErrorMessage(failure, '无法读取分析明细。'))
      }
    }).finally(() => {
      if (largeQueryVersion.current === version) setLargeLoading(false)
    })
    return invalidate
  }, [
    activeTab,
    deferredLargeQuery,
    effectiveLargeScope,
    largeCategory,
    largeMinSize,
    largeRetryNonce,
    onQueryFiles,
    scanGeneration,
    useInstantLarge,
  ])

  useLayoutEffect(() => {
    const version = ++coldQueryVersion.current
    const invalidate = () => { ++coldQueryVersion.current }
    setExtraCold(null)
    setColdPage(null)
    if (activeTab !== 'cold') return invalidate
    if (useInstantCold) {
      setColdError('')
      setColdLoading(false)
      return invalidate
    }
    setColdError('')
    setColdLoading(true)
    void onQueryFiles({
      mode: 'cold',
      minSize: coldMinSize,
      olderThanDays: coldDays,
      mountScope: effectiveColdScope,
      search: deferredColdQuery.trim() || undefined,
      sort: coldSort,
      offset: 0,
      limit: PAGE_SIZE,
    }).then((page) => {
      if (coldQueryVersion.current === version && page) setColdPage(page)
    }).catch((failure: unknown) => {
      if (coldQueryVersion.current === version) {
        setColdPage(null)
        setColdError(commandErrorMessage(failure, '无法读取分析明细。'))
      }
    }).finally(() => {
      if (coldQueryVersion.current === version) setColdLoading(false)
    })
    return invalidate
  }, [
    activeTab,
    coldDays,
    coldMinSize,
    coldRetryNonce,
    coldSort,
    deferredColdQuery,
    effectiveColdScope,
    onQueryFiles,
    scanGeneration,
    useInstantCold,
  ])

  const displayedLargePage = useMemo<FileToolsInsightsPage | null>(() => {
    if (useInstantLarge && initialLargest) {
      if (extraLarge && extraLarge.scanGeneration === scanGeneration) {
        return {
          totalCount: initialLargest.totalCount,
          totalBytes: initialLargest.totalBytes,
          items: [...initialLargest.items, ...extraLarge.items],
          hasMore: extraLarge.hasMore,
        }
      }
      return initialLargest
    }
    return largePage
  }, [extraLarge, initialLargest, largePage, scanGeneration, useInstantLarge])

  const displayedColdPage = useMemo<FileToolsInsightsPage | null>(() => {
    if (useInstantCold && initialCold) {
      if (extraCold && extraCold.scanGeneration === scanGeneration) {
        return {
          totalCount: initialCold.totalCount,
          totalBytes: initialCold.totalBytes,
          items: [...initialCold.items, ...extraCold.items],
          hasMore: extraCold.hasMore,
        }
      }
      return initialCold
    }
    return coldPage
  }, [coldPage, extraCold, initialCold, scanGeneration, useInstantCold])

  const loadMoreLarge = () => {
    if (!displayedLargePage || !displayedLargePage.hasMore || largeLoading) return
    const version = largeQueryVersion.current
    setLargeError('')
    setLargeLoading(true)
    void onQueryFiles({
      mode: 'largest',
      minSize: largeMinSize,
      category: largeCategory,
      mountScope: effectiveLargeScope,
      search: deferredLargeQuery.trim() || undefined,
      sort: 'sizeDesc',
      offset: displayedLargePage.items.length,
      limit: PAGE_SIZE,
    }).then((next) => {
      if (!next || largeQueryVersion.current !== version) return
      if (useInstantLarge) {
        setExtraLarge((prev) => ({
          scanGeneration,
          items: prev && prev.scanGeneration === scanGeneration
            ? [...prev.items, ...next.items]
            : [...next.items],
          hasMore: next.hasMore,
        }))
      } else {
        setLargePage((prev) => prev
          ? { ...next, items: [...prev.items, ...next.items] }
          : next)
      }
    }).catch((failure: unknown) => {
      if (largeQueryVersion.current !== version) return
      setLargeError(commandErrorMessage(failure, '无法读取分析明细。'))
    }).finally(() => {
      if (largeQueryVersion.current === version) setLargeLoading(false)
    })
  }

  const loadMoreCold = () => {
    if (!displayedColdPage || !displayedColdPage.hasMore || coldLoading) return
    const version = coldQueryVersion.current
    setColdError('')
    setColdLoading(true)
    void onQueryFiles({
      mode: 'cold',
      minSize: coldMinSize,
      olderThanDays: coldDays,
      mountScope: effectiveColdScope,
      search: deferredColdQuery.trim() || undefined,
      sort: coldSort,
      offset: displayedColdPage.items.length,
      limit: PAGE_SIZE,
    }).then((next) => {
      if (!next || coldQueryVersion.current !== version) return
      if (useInstantCold) {
        setExtraCold((prev) => ({
          scanGeneration,
          items: prev && prev.scanGeneration === scanGeneration
            ? [...prev.items, ...next.items]
            : [...next.items],
          hasMore: next.hasMore,
        }))
      } else {
        setColdPage((prev) => prev
          ? { ...next, items: [...prev.items, ...next.items] }
          : next)
      }
    }).catch((failure: unknown) => {
      if (coldQueryVersion.current !== version) return
      setColdError(commandErrorMessage(failure, '无法读取分析明细。'))
    }).finally(() => {
      if (coldQueryVersion.current === version) setColdLoading(false)
    })
  }

  const sortedCategories = useMemo(() => {
    const items = [...results.insights.typeBreakdown]
    items.sort((left, right) => {
      if (typesSort === 'files') {
        return right.files - left.files || right.bytes - left.bytes
      }
      return right.bytes - left.bytes || right.files - left.files
    })
    return items
  }, [results.insights.typeBreakdown, typesSort])

  const totalTypeBytes = useMemo(
    () => results.insights.typeBreakdown.reduce((sum, item) => sum + item.bytes, 0),
    [results.insights.typeBreakdown],
  )
  const totalTypeFiles = useMemo(
    () => results.insights.typeBreakdown.reduce((sum, item) => sum + item.files, 0),
    [results.insights.typeBreakdown],
  )

  const inspectCategory = (category: FileCategory) => {
    setLargeCategory(category)
    setLargeMinSize(0)
    onTabChange('largest')
  }

  const renderFileActions = (entry: FileToolsEntry, name: string) => {
    const mountId = mountIdFor(entry)
    const openable = Boolean(mountId && onOpenInFiles && canOpenInFiles?.(mountId))
    return (
      <div className="ft-actions-cell" role="cell">
        {openable && onOpenInFiles ? (
          <button
            className="row-action ft-row-action"
            type="button"
            aria-label={`打开 ${name} 所在位置`}
            title="在我的文件中定位"
            disabled={busy}
            onClick={() => onOpenInFiles(mountId, entry.path, false)}
          >
            <FolderOpen size={15} strokeWidth={1.8} />
          </button>
        ) : null}
        {entry.removable ? (
          <button
            className="danger-button ft-compact-btn"
            type="button"
            disabled={busy}
            onClick={() => onRemoveFile({ target: entry, kind: 'file' })}
          >
            <Trash2 size={13} strokeWidth={1.85} aria-hidden="true" />
            删除
          </button>
        ) : (
          <span
            className="ft-pill ft-pill--muted"
            title="仅主存储且未受保护的常规文件支持直接删除"
          >
            <Lock size={11} aria-hidden="true" />
            仅供查看
          </span>
        )}
      </div>
    )
  }

  return (
    <section className="ft-panel" aria-label="存储洞察">
      {activeTab === 'largest' ? (
        <div className="ft-insights-section">
          <div className="ft-toolbar">
            <div className="ft-toolbar__left">
              <div className="ft-filter-chips" role="group" aria-label="大文件体积阈值">
                {SIZE_THRESHOLDS.map((item) => (
                  <button
                    key={item.minSize}
                    type="button"
                    className={`sync-filter-chip${largeMinSize === item.minSize ? ' sync-filter-chip--active' : ''}`}
                    onClick={() => setLargeMinSize(item.minSize)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {largeCategory ? (
                <button
                  type="button"
                  className="ft-pill ft-pill--accent ft-filter-dismiss"
                  onClick={() => setLargeCategory(null)}
                  title="清除类型筛选"
                >
                  <span>类型：{FILE_CATEGORY_META[largeCategory].label}</span>
                  <X size={11} strokeWidth={2.3} aria-hidden="true" />
                </button>
              ) : null}
              {results.mounts.length > 1 ? (
                <select
                  className="mount-select ft-inline-select"
                  aria-label="按存储位置筛选大文件"
                  value={effectiveLargeScope === null ? '' : String(effectiveLargeScope)}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    setLargeScope(value === '' ? null : Number(value))
                  }}
                >
                  <option value="">全部存储位置</option>
                  {results.mounts.map((mount, idx) => (
                    <option key={mount.id} value={idx} translate="no">{mount.name}</option>
                  ))}
                </select>
              ) : null}
            </div>

            <div className="ft-toolbar__right">
              {displayedLargePage ? (
                <div className="ft-inline-stat">
                  <strong>{displayedLargePage.totalCount}</strong>
                  <span>个文件 ·</span>
                  <strong>{formatBytes(displayedLargePage.totalBytes)}</strong>
                </div>
              ) : null}
              <label className="search-box ft-search">
                <Search size={14} strokeWidth={1.8} />
                <input
                  type="search"
                  value={largeQuery}
                  onChange={(event) => setLargeQuery(event.currentTarget.value)}
                  placeholder="筛选大文件或路径"
                  aria-label="筛选大文件或路径"
                />
              </label>
            </div>
          </div>

          {largeError && !displayedLargePage ? (
            <div className="empty-state ft-empty-compact" role="alert">
              <span className="ft-empty-icon" aria-hidden="true">
                <TriangleAlert size={22} strokeWidth={1.7} />
              </span>
              <h2>{largeError}</h2>
              <button
                className="secondary-button"
                type="button"
                onClick={() => setLargeRetryNonce((value) => value + 1)}
              >
                重试
              </button>
            </div>
          ) : largeLoading && !displayedLargePage ? (
            <div className="ft-inline-loading" role="status">
              <LoaderCircle size={15} className="spin" aria-hidden="true" />
              <span>正在汇总大文件排行榜…</span>
            </div>
          ) : displayedLargePage && displayedLargePage.items.length === 0 ? (
            <div className="empty-state ft-empty-compact">
              <span className="ft-empty-icon" aria-hidden="true">
                <HardDrive size={22} strokeWidth={1.7} />
              </span>
              <h2>没有符合条件的大文件</h2>
              <p>尝试降低体积门槛，或清空类型与关键字筛选。</p>
            </div>
          ) : displayedLargePage ? (
            <>
              {largeError ? (
                <div className="notice notice--error ft-notice" role="alert">{largeError}</div>
              ) : null}
              <div className="ft-table" role="table" aria-label="大文件排行榜">
                <div className="ft-table__head ft-large-grid" role="row">
                  <span role="columnheader">#</span>
                  <span role="columnheader">文件名称</span>
                  <span role="columnheader">空间占比</span>
                  <span className="ft-align-right" role="columnheader">大小</span>
                  <span className="ft-align-right" role="columnheader">修改时间</span>
                  <span className="ft-align-right" role="columnheader">操作</span>
                </div>

                <div className="ft-table__body" role="rowgroup">
                  {displayedLargePage.items.map((entry, idx) => {
                    const name = entryBasename(entry.path)
                    const parent = entryParentPath(entry.path)
                    const ratio = summary.totalBytes > 0
                      ? Math.min(100, (entry.size / summary.totalBytes) * 100)
                      : 0
                    const rank = idx + 1
                    return (
                      <div className="ft-table__row ft-large-grid" key={entryKey(entry)} role="row">
                        <div className="ft-rank-cell" role="cell">
                          <span className={`ft-rank-badge${rank <= 3 ? ' ft-rank-badge--top' : ''}`}>
                            {rank}
                          </span>
                        </div>

                        <div className="ft-entry-cell" role="cell">
                          <FileTypeIcon kind={fileKindByName(name)} />
                          <div className="ft-entry-cell__text">
                            <div className="ft-entry-cell__title-row">
                              <span className="ft-entry-name" translate="no" title={entry.path}>{name}</span>
                              {results.mounts.length > 1 ? (
                                <span className="ft-mount-tag" translate="no">{mountName(entry)}</span>
                              ) : null}
                            </div>
                            <span className="ft-entry-path" translate="no" title={entry.path}>{parent}</span>
                          </div>
                        </div>

                        <div className="ft-bar-cell" role="cell">
                          <div className="ft-bar-track" aria-hidden="true">
                            <span
                              className="ft-bar-fill"
                              style={{ width: `${ratio > 0 ? Math.max(ratio, 1.5) : 0}%` }}
                            />
                          </div>
                          <span className="ft-bar-pct">{formatSharePercent(entry.size, summary.totalBytes)}</span>
                        </div>

                        <div className="ft-num-cell ft-align-right" role="cell">
                          {formatBytes(entry.size)}
                        </div>

                        <div className="ft-muted-cell ft-align-right" role="cell">
                          {entry.modified ? formatModified(entry.modified) : '—'}
                        </div>

                        {renderFileActions(entry, name)}
                      </div>
                    )
                  })}
                </div>

                {displayedLargePage.hasMore ? (
                  <div className="ft-load-more">
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={largeLoading}
                      onClick={loadMoreLarge}
                    >
                      {largeLoading ? '正在加载…' : '显示更多'}
                    </button>
                    <span className="ft-load-more__meta">
                      剩余 {displayedLargePage.totalCount - displayedLargePage.items.length} 项
                    </span>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      {activeTab === 'types' ? (
        <div className="ft-insights-section">
          {sortedCategories.length === 0 ? (
            <div className="empty-state ft-empty-compact">
              <span className="ft-empty-icon" aria-hidden="true">
                <Layers size={22} strokeWidth={1.7} />
              </span>
              <h2>没有可统计的文件类型</h2>
              <p>当前扫描范围内尚未发现常规文件。</p>
            </div>
          ) : (
            <>
              <div className="ft-insights-card">
                <div className="ft-insights-card__head">
                  <div>
                    <strong>存储构成</strong>
                    <span>
                      共 {totalTypeFiles} 个文件 · 合计 {formatBytes(totalTypeBytes)}
                    </span>
                  </div>
                  <div className="ft-filter-chips" role="group" aria-label="排序方式">
                    <button
                      type="button"
                      className={`sync-filter-chip${typesSort === 'bytes' ? ' sync-filter-chip--active' : ''}`}
                      onClick={() => setTypesSort('bytes')}
                    >
                      按体积排序
                    </button>
                    <button
                      type="button"
                      className={`sync-filter-chip${typesSort === 'files' ? ' sync-filter-chip--active' : ''}`}
                      onClick={() => setTypesSort('files')}
                    >
                      按数量排序
                    </button>
                  </div>
                </div>

                <div className="ft-insights-bar" role="img" aria-label="按文件类型体积占比分布条">
                  {sortedCategories.map((item) => {
                    const meta = FILE_CATEGORY_META[item.category]
                    const ratio = totalTypeBytes > 0 ? (item.bytes / totalTypeBytes) * 100 : 0
                    if (ratio <= 0) return null
                    return (
                      <span
                        key={item.category}
                        className="ft-insights-bar__seg"
                        style={{
                          width: `${Math.max(ratio, 0.8)}%`,
                          backgroundColor: `var(${meta.colorVar})`,
                        }}
                        title={`${meta.label} · ${formatBytes(item.bytes)} (${formatSharePercent(item.bytes, totalTypeBytes)})`}
                      />
                    )
                  })}
                </div>

                <div className="ft-insights-legend">
                  {sortedCategories.slice(0, 6).map((item) => {
                    const meta = FILE_CATEGORY_META[item.category]
                    return (
                      <button
                        key={item.category}
                        type="button"
                        className="ft-legend-item"
                        onClick={() => inspectCategory(item.category)}
                        title={`查看 ${meta.label} 文件`}
                      >
                        <span
                          className="ft-legend-item__dot"
                          style={{ backgroundColor: `var(${meta.colorVar})` }}
                          aria-hidden="true"
                        />
                        <span>{meta.label}</span>
                        <strong>{formatSharePercent(item.bytes, totalTypeBytes)}</strong>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="ft-table" role="table" aria-label="按文件类型分布">
                <div className="ft-table__head ft-types-grid" role="row">
                  <span role="columnheader">文件类型与常见扩展名</span>
                  <span role="columnheader">体积占比</span>
                  <span className="ft-align-right" role="columnheader">总大小</span>
                  <span className="ft-align-right" role="columnheader">文件数</span>
                  <span className="ft-align-right" role="columnheader">平均大小</span>
                  <span className="ft-align-right" role="columnheader">操作</span>
                </div>

                <div className="ft-table__body" role="rowgroup">
                  {sortedCategories.map((item) => {
                    const meta = FILE_CATEGORY_META[item.category]
                    const ratio = totalTypeBytes > 0
                      ? Math.min(100, (item.bytes / totalTypeBytes) * 100)
                      : 0
                    const avgSize = item.files > 0 ? Math.round(item.bytes / item.files) : 0
                    return (
                      <div className="ft-table__row ft-types-grid" key={item.category} role="row">
                        <div className="ft-entry-cell" role="cell">
                          <FileTypeIcon kind={meta.iconKind} />
                          <div className="ft-entry-cell__text">
                            <span className="ft-entry-name">{meta.label}</span>
                            <div className="ft-ext-list">
                              {item.topExtensions.map((ext) => (
                                <span
                                  className="ft-ext-chip"
                                  key={ext.extension || 'none'}
                                  translate={ext.extension ? 'no' : undefined}
                                  title={`${ext.extension ? `.${ext.extension}` : '无扩展名'} · ${ext.files} 个文件 · ${formatBytes(ext.bytes)}`}
                                >
                                  {ext.extension ? `.${ext.extension}` : '无扩展名'}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="ft-bar-cell" role="cell">
                          <div className="ft-bar-track" aria-hidden="true">
                            <span
                              className="ft-bar-fill"
                              style={{
                                width: `${ratio > 0 ? Math.max(ratio, 1.5) : 0}%`,
                                backgroundColor: `var(${meta.colorVar})`,
                              }}
                            />
                          </div>
                          <span className="ft-bar-pct">{formatSharePercent(item.bytes, totalTypeBytes)}</span>
                        </div>

                        <div className="ft-num-cell ft-align-right" role="cell">
                          {formatBytes(item.bytes)}
                        </div>

                        <div className="ft-muted-cell ft-align-right" role="cell">
                          {item.files} <span>个文件</span>
                        </div>

                        <div className="ft-muted-cell ft-align-right" role="cell">
                          {formatBytes(avgSize)}
                        </div>

                        <div className="ft-actions-cell" role="cell">
                          <button
                            className="button button--subtle ft-compact-btn"
                            type="button"
                            onClick={() => inspectCategory(item.category)}
                          >
                            <span>查看文件</span>
                            <ArrowRight size={13} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === 'cold' ? (
        <div className="ft-insights-section">
          <div className="ft-toolbar">
            <div className="ft-toolbar__left">
              <div className="ft-filter-chips" role="group" aria-label="未修改时长阈值">
                {COLD_DAY_THRESHOLDS.map((item) => (
                  <button
                    key={item.days}
                    type="button"
                    className={`sync-filter-chip${coldDays === item.days ? ' sync-filter-chip--active' : ''}`}
                    onClick={() => setColdDays(item.days)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <select
                className="mount-select ft-inline-select"
                aria-label="冷数据体积筛选"
                value={String(coldMinSize)}
                onChange={(event) => setColdMinSize(Number(event.currentTarget.value))}
              >
                {COLD_SIZE_THRESHOLDS.map((item) => (
                  <option key={item.minSize} value={item.minSize}>
                    {item.minSize === 0 ? '全部体积' : item.label}
                  </option>
                ))}
              </select>
              {results.mounts.length > 1 ? (
                <select
                  className="mount-select ft-inline-select"
                  aria-label="按存储位置筛选冷数据"
                  value={effectiveColdScope === null ? '' : String(effectiveColdScope)}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    setColdScope(value === '' ? null : Number(value))
                  }}
                >
                  <option value="">全部存储位置</option>
                  {results.mounts.map((mount, idx) => (
                    <option key={mount.id} value={idx} translate="no">{mount.name}</option>
                  ))}
                </select>
              ) : null}
            </div>

            <div className="ft-toolbar__right">
              {displayedColdPage ? (
                <div className="ft-inline-stat">
                  <strong>{displayedColdPage.totalCount}</strong>
                  <span>个文件 ·</span>
                  <strong>{formatBytes(displayedColdPage.totalBytes)}</strong>
                  <span>({formatSharePercent(displayedColdPage.totalBytes, summary.totalBytes)})</span>
                </div>
              ) : null}
              <select
                className="mount-select ft-inline-select"
                aria-label="冷数据排序"
                value={coldSort}
                onChange={(event) => setColdSort(event.currentTarget.value as InsightsSort)}
              >
                <option value="sizeDesc">按体积</option>
                <option value="modifiedAsc">按最早时间</option>
              </select>
              <label className="search-box ft-search">
                <Search size={14} strokeWidth={1.8} />
                <input
                  type="search"
                  value={coldQuery}
                  onChange={(event) => setColdQuery(event.currentTarget.value)}
                  placeholder="筛选冷数据或路径"
                  aria-label="筛选冷数据或路径"
                />
              </label>
            </div>
          </div>

          {coldError && !displayedColdPage ? (
            <div className="empty-state ft-empty-compact" role="alert">
              <span className="ft-empty-icon" aria-hidden="true">
                <TriangleAlert size={22} strokeWidth={1.7} />
              </span>
              <h2>{coldError}</h2>
              <button
                className="secondary-button"
                type="button"
                onClick={() => setColdRetryNonce((value) => value + 1)}
              >
                重试
              </button>
            </div>
          ) : coldLoading && !displayedColdPage ? (
            <div className="ft-inline-loading" role="status">
              <LoaderCircle size={15} className="spin" aria-hidden="true" />
              <span>正在筛查长期未修改文件…</span>
            </div>
          ) : displayedColdPage && displayedColdPage.items.length === 0 ? (
            <div className="empty-state ft-empty-compact">
              <span className="ft-empty-icon ft-empty-icon--success" aria-hidden="true">
                <CheckCircle2 size={22} strokeWidth={1.7} />
              </span>
              <h2>没有找到符合条件的冷数据</h2>
              <p>尝试缩短未修改天数门槛，或放宽体积与搜索条件。</p>
            </div>
          ) : displayedColdPage ? (
            <>
              {coldError ? (
                <div className="notice notice--error ft-notice" role="alert">{coldError}</div>
              ) : null}
              <div className="ft-table" role="table" aria-label="冷数据列表">
                <div className="ft-table__head ft-cold-grid" role="row">
                  <span role="columnheader">文件名称</span>
                  <span role="columnheader">距今未动</span>
                  <span className="ft-align-right" role="columnheader">修改时间</span>
                  <span className="ft-align-right" role="columnheader">大小</span>
                  <span className="ft-align-right" role="columnheader">操作</span>
                </div>

                <div className="ft-table__body" role="rowgroup">
                  {displayedColdPage.items.map((entry) => {
                    const name = entryBasename(entry.path)
                    const parent = entryParentPath(entry.path)
                    return (
                      <div className="ft-table__row ft-cold-grid" key={entryKey(entry)} role="row">
                        <div className="ft-entry-cell" role="cell">
                          <FileTypeIcon kind={fileKindByName(name)} />
                          <div className="ft-entry-cell__text">
                            <div className="ft-entry-cell__title-row">
                              <span className="ft-entry-name" translate="no" title={entry.path}>{name}</span>
                              {results.mounts.length > 1 ? (
                                <span className="ft-mount-tag" translate="no">{mountName(entry)}</span>
                              ) : null}
                            </div>
                            <span className="ft-entry-path" translate="no" title={entry.path}>{parent}</span>
                          </div>
                        </div>

                        <div role="cell">
                          <span className="ft-pill ft-pill--subtle">{formatColdAge(entry.modified)}</span>
                        </div>

                        <div className="ft-muted-cell ft-align-right" role="cell">
                          {entry.modified ? formatModified(entry.modified) : '—'}
                        </div>

                        <div className="ft-num-cell ft-align-right" role="cell">
                          {formatBytes(entry.size)}
                        </div>

                        {renderFileActions(entry, name)}
                      </div>
                    )
                  })}
                </div>

                {displayedColdPage.hasMore ? (
                  <div className="ft-load-more">
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={coldLoading}
                      onClick={loadMoreCold}
                    >
                      {coldLoading ? '正在加载…' : '显示更多'}
                    </button>
                    <span className="ft-load-more__meta">
                      剩余 {displayedColdPage.totalCount - displayedColdPage.items.length} 项
                    </span>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          {results.insights.unknownModifiedCount > 0 ? (
            <p className="ft-footnote">
              另有 {results.insights.unknownModifiedCount} 个文件缺少有效修改时间，未纳入冷数据统计。
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
