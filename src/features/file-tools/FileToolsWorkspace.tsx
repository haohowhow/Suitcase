import {
  ChartColumn,
  CloudDownload,
  CopyCheck,
  Database,
  Folder,
  FolderX,
  LoaderCircle,
  PieChart,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FileTypeIcon } from '../../components/FileTypeIcon'
import { Modal } from '../../components/Modal'
import { WorkspaceTabs, type WorkspaceTabItem } from '../../components/WorkspaceTabs'
import { useFileToolsManager, type FileToolsController } from '../../hooks/useFileToolsManager'
import type { KoofrMount } from '../../types/backend'
import type { FileToolId, FileToolsEntry, ScanFileToolId } from '../../types/fileTools'
import { fileKindByName, formatBytes, formatModified } from '../../utils/format'
import { BatchRenameView } from './BatchRenameView'
import { DuplicatesView } from './DuplicatesView'
import { EmptyFoldersView } from './EmptyFoldersView'
import {
  entryBasename,
  type FileToolsRemoval,
} from './fileToolsHelpers'
import { ScanScopePicker } from './ScanScopePicker'
import { SpaceUsageView } from './SpaceUsageView'
import { StorageInsightsView, type InsightsTab } from './StorageInsightsView'
import './fileTools.css'

interface FileToolsWorkspaceProps {
  readonly currentMountId: string
  readonly currentPath: string
  readonly onRemoteChange: () => void
  readonly controller?: FileToolsController
  readonly initialTool?: FileToolId
  readonly workspaceMounts?: readonly KoofrMount[]
  readonly onOpenLocation?: (mountId: string, path: string, directory: boolean) => void
}

const SCAN_TOOL_META: Record<ScanFileToolId, {
  readonly title: string
  readonly description: string
  readonly tone: ScanFileToolId
  readonly icon: typeof PieChart
}> = {
  usage: {
    title: '空间占用',
    description: '按目录逐层统计体积占比与文件数量，快速定位大文件夹。',
    tone: 'usage',
    icon: PieChart,
  },
  insights: {
    title: '存储洞察',
    description: '查看大文件排行榜、按文件类型的空间构成以及长期未修改的冷数据。',
    tone: 'insights',
    icon: ChartColumn,
  },
  empty: {
    title: '空文件夹',
    description: '找出不含任何内容的目录，支持安全删除主存储中的空目录。',
    tone: 'empty',
    icon: FolderX,
  },
  duplicates: {
    title: '重复文件',
    description: '通过内容哈希精确比对重复副本，跨云候选支持按需内容校验。',
    tone: 'duplicates',
    icon: CopyCheck,
  },
}

export function FileToolsWorkspace(props: FileToolsWorkspaceProps) {
  if (props.controller) {
    return <FileToolsWorkspaceView {...props} controller={props.controller} />
  }
  return <StandaloneFileToolsWorkspace {...props} />
}

function StandaloneFileToolsWorkspace(props: FileToolsWorkspaceProps) {
  const controller = useFileToolsManager({
    authState: 'signedIn',
    initialTool: props.initialTool,
    onRemoteChange: props.onRemoteChange,
  })
  return <FileToolsWorkspaceView {...props} controller={controller} />
}

interface FileToolsWorkspaceViewProps extends FileToolsWorkspaceProps {
  readonly controller: FileToolsController
}

function FileToolsWorkspaceView({
  currentMountId,
  currentPath,
  controller,
  workspaceMounts,
  onOpenLocation,
}: FileToolsWorkspaceViewProps) {
  const [removal, setRemoval] = useState<FileToolsRemoval | null>(null)
  const [insightsTab, setInsightsTab] = useState<InsightsTab>('largest')
  const [scopeModalOpen, setScopeModalOpen] = useState(false)

  const {
    view,
    mounts,
    mountsLoading,
    sharedUnavailable,
    selectedMounts,
    onlyCurrentFolder,
    results,
    summary,
    scanGeneration,
    staleAfterRename,
    breadcrumb,
    children,
    work,
    scanRefresh,
    activeScanScopes,
    verifyingSize,
    progress,
    batchRenameProgress,
    notice,
    error,
    ensureMountsLoaded,
    refreshMounts,
    toggleMount,
    selectAllOnline,
    selectPrimaryOnly,
    setOnlyCurrentFolder,
    scan,
    cancelScan,
    browse,
    queryInsights,
    verify,
    cancelVerification,
    remove,
    executeBatchRename,
    cancelBatchRename,
  } = controller

  useEffect(() => {
    ensureMountsLoaded()
  }, [ensureMountsLoaded])

  const canScopeToFolder = currentPath !== '/'
    && selectedMounts.length === 1
    && selectedMounts[0] === currentMountId

  const browsableMountIds = useMemo(
    () => new Set((workspaceMounts ?? []).filter((mount) => mount.online).map((mount) => mount.id)),
    [workspaceMounts],
  )

  const canOpenInFiles = useCallback(
    (mountId: string) => Boolean(onOpenLocation && browsableMountIds.has(mountId)),
    [browsableMountIds, onOpenLocation],
  )

  const insightsTabs = useMemo<readonly WorkspaceTabItem<InsightsTab>[]>(() => [
    { id: 'largest', label: '大文件' },
    { id: 'types', label: '文件类型' },
    {
      id: 'cold',
      label: '冷数据',
      badge: summary && summary.cold180dCount > 0 ? summary.cold180dCount : undefined,
    },
  ], [summary])

  const triggerScan = (refresh = false) => {
    setScopeModalOpen(false)
    void scan({ refresh, currentMountId, currentPath })
  }

  const confirmRemove = () => {
    if (!removal) return
    const targetRemoval = removal
    setRemoval(null)
    void remove(targetRemoval)
  }

  const mountName = (entry: FileToolsEntry) => results?.mounts[entry.id.scope]?.name ?? ''

  const scopeTriggerMeta = useMemo(() => {
    if (!results) return { label: '调整扫描范围', title: '调整扫描范围' }
    const fullNames = results.roots.map((root) => {
      const name = results.mounts[root.id.scope]?.name ?? ''
      return root.path === '/' ? name : `${name} · ${root.path}`
    })
    const label = results.roots.length === 1
      ? fullNames[0]
      : `${results.roots.length} 个位置`
    const details = [`范围：${fullNames.join('、')}`]
    if (results.cachedFolders > 0) {
      details.push(`已复用目录缓存 ${results.cachedFolders} 个文件夹`)
    }
    if (summary?.hasIncompleteRoot) {
      details.push('部分目录无法读取或受到保护，结果仅包含已扫描的内容')
    }
    details.push('点击调整扫描范围')
    return {
      label,
      title: details.join(' · '),
      hasSingleRoot: results.roots.length === 1,
    }
  }, [results, summary?.hasIncompleteRoot])

  const renderDeleteModal = () => {
    if (!removal) return null
    return (
      <Modal
        title={removal.keep ? '删除重复文件？' : removal.target.directory ? '删除空文件夹？' : '删除文件？'}
        actionLabel="删除"
        secondaryActionLabel="取消"
        onClose={() => setRemoval(null)}
        onSecondaryAction={() => setRemoval(null)}
        onAction={confirmRemove}
        className="vault-key-modal--danger"
      >
        <div className="ft-confirm-modal">
          <div className="ft-confirm-box ft-confirm-box--danger">
            <span className="ft-confirm-box__label">
              <Trash2 size={13} aria-hidden="true" />
              <span>即将删除</span>
            </span>
            <div className="ft-confirm-box__item">
              {removal.target.directory ? (
                <Folder size={16} aria-hidden="true" />
              ) : (
                <FileTypeIcon kind={fileKindByName(entryBasename(removal.target.path))} />
              )}
              <div className="ft-confirm-box__meta">
                <strong translate="no">{mountName(removal.target)} · {removal.target.path}</strong>
                {!removal.target.directory ? (
                  <small>
                    {formatBytes(removal.target.size)}
                    {removal.target.modified ? ` · ${formatModified(removal.target.modified)}` : ''}
                  </small>
                ) : null}
              </div>
            </div>
          </div>

          {removal.keep ? (
            <div className="ft-confirm-box ft-confirm-box--keep">
              <span className="ft-confirm-box__label">
                <ShieldCheck size={13} aria-hidden="true" />
                <span>将保留此副本</span>
              </span>
              <div className="ft-confirm-box__meta">
                <strong translate="no">{mountName(removal.keep)} · {removal.keep.path}</strong>
              </div>
            </div>
          ) : null}

          <p className="ft-confirm-modal__note">
            删除前会再次校验文件或目录未被修改；Koofr 主存储中删除的项目会移入回收站。
          </p>
        </div>
      </Modal>
    )
  }

  if (view === 'rename') {
    return (
      <main className="workspace ft-workspace" aria-label="批量重命名">
        <BatchRenameView
          mounts={mounts}
          mountsLoading={mountsLoading}
          currentMountId={currentMountId}
          currentPath={currentPath}
          busy={work === 'remove' || work === 'verify' || work === 'browse'}
          renameProgress={batchRenameProgress}
          globalError={error}
          globalNotice={notice}
          onExecuteRename={executeBatchRename}
          onCancelRename={cancelBatchRename}
          canOpenInFiles={canOpenInFiles}
          onOpenInFiles={onOpenLocation}
        />
      </main>
    )
  }

  const meta = SCAN_TOOL_META[view]
  const ToolIcon = meta.icon
  const canStartScan = work === null && batchRenameProgress === null && selectedMounts.length > 0

  return (
    <main className="workspace ft-workspace" aria-label={meta.title}>
      {work === 'scan' ? (
        <>
          <div className="workspace__topbar ft-topbar">
            <div className="ft-topbar__left">
              <h1 className="ft-topbar__title">{meta.title}</h1>
            </div>
          </div>
          <div className="ft-body">
            <section className="ft-scan-stage" aria-label="扫描进度">
              <div className="ft-scan-stage__card">
                <span className="ft-scan-stage__icon" aria-hidden="true">
                  <LoaderCircle size={24} strokeWidth={1.85} className="spin" />
                </span>
                <h2>{scanRefresh ? '正在从云端重新扫描…' : '正在扫描云端目录…'}</h2>
                <div className="ft-scan-stage__counter" role="status">
                  <span>已扫描文件夹</span>
                  <strong>{progress.folders}</strong>
                </div>
                {activeScanScopes.length > 0 ? (
                  <div className="ft-scan-stage__scopes">
                    {activeScanScopes.map((scope) => (
                      <span className="ft-mount-tag" key={`${scope.mountId}:${scope.path}`} translate="no">
                        <Database size={11} aria-hidden="true" />
                        {scope.path === '/' ? scope.name : `${scope.name} · ${scope.path}`}
                      </span>
                    ))}
                  </div>
                ) : null}
                <p className="ft-scan-stage__hint">
                  扫描仅读取目录结构，不下载文件内容；切换其他页面不会中断扫描，保险箱与分卷包自动跳过。
                </p>
                <button className="secondary-button" type="button" onClick={cancelScan}>
                  取消扫描
                </button>
              </div>
            </section>
          </div>
        </>
      ) : results !== null && summary !== null ? (
        <>
          <div className="workspace__topbar ft-topbar">
            <div className="ft-topbar__left">
              <h1 className="ft-topbar__title">{meta.title}</h1>

              {view === 'insights' ? (
                <WorkspaceTabs
                  ariaLabel="存储洞察视图"
                  items={insightsTabs}
                  activeId={insightsTab}
                  onChange={setInsightsTab}
                />
              ) : view === 'usage' ? (
                <span className="ft-topbar__stat">
                  {formatBytes(summary.totalBytes)} · {summary.totalFiles} <span>个文件</span>
                </span>
              ) : view === 'empty' ? (
                <span className="ft-topbar__stat">
                  {summary.emptyCount} <span>个</span>
                  {summary.removableEmptyCount > 0 ? ` · ${summary.removableEmptyCount} 可清理` : ''}
                </span>
              ) : (
                <span className="ft-topbar__stat">
                  {summary.duplicateGroupCount} <span>组已确认</span>
                  {summary.removableReclaimableBytes > 0
                    ? ` · 可释放 ${formatBytes(summary.removableReclaimableBytes)}`
                    : summary.candidateGroupCount > 0
                      ? ` · 另有 ${summary.candidateGroupCount} 组待核验`
                      : ''}
                </span>
              )}
            </div>

            <div className="ft-topbar__actions">
              <button
                className="ft-scope-trigger"
                type="button"
                aria-label="调整扫描范围"
                title={scopeTriggerMeta.title}
                disabled={work !== null || batchRenameProgress !== null}
                onClick={() => setScopeModalOpen(true)}
              >
                <SlidersHorizontal size={13} strokeWidth={1.85} aria-hidden="true" />
                <span translate={scopeTriggerMeta.hasSingleRoot ? 'no' : undefined}>
                  {scopeTriggerMeta.label}
                </span>
                {summary.hasIncompleteRoot ? (
                  <TriangleAlert size={12} className="ft-scope-trigger__warn" aria-hidden="true" />
                ) : null}
              </button>

              <button
                className="icon-button icon-button--bordered"
                type="button"
                aria-label="重新扫描"
                title="重新扫描（复用目录缓存）"
                disabled={!canStartScan}
                onClick={() => triggerScan(false)}
              >
                <RefreshCw size={15} strokeWidth={1.85} />
              </button>

              <button
                className="secondary-button"
                type="button"
                title="忽略缓存，强制从云端重新扫描"
                disabled={!canStartScan}
                onClick={() => triggerScan(true)}
              >
                <CloudDownload size={14} strokeWidth={1.85} aria-hidden="true" />
                <span>云端重扫</span>
              </button>
            </div>
          </div>

          <div className="ft-body">
            {error ? <div className="notice notice--error ft-notice" role="alert">{error}</div> : null}
            {notice ? <div className="notice notice--info ft-notice" role="status">{notice}</div> : null}
            {work === 'remove' ? (
              <div className="ft-verify-banner" role="status">
                <LoaderCircle size={15} className="spin" aria-hidden="true" />
                <span>正在删除所选项目…</span>
              </div>
            ) : null}
            {staleAfterRename ? (
              <div className="ft-stale-banner" role="status">
                <div className="ft-stale-banner__copy">
                  <TriangleAlert size={14} aria-hidden="true" />
                  <span>云端目录已重命名，建议重新扫描以更新分析结果。</span>
                </div>
                <button
                  className="button button--subtle ft-compact-btn"
                  type="button"
                  disabled={!canStartScan}
                  onClick={() => triggerScan(false)}
                >
                  立即重扫
                </button>
              </div>
            ) : null}

            {view === 'usage' ? (
              <SpaceUsageView
                results={results}
                breadcrumb={breadcrumb}
                childrenEntries={children}
                busy={work !== null}
                browsing={work === 'browse'}
                onBrowse={(next) => void browse(next)}
                canOpenInFiles={canOpenInFiles}
                onOpenInFiles={onOpenLocation}
              />
            ) : null}

            {view === 'insights' ? (
              <StorageInsightsView
                results={results}
                summary={summary}
                scanGeneration={scanGeneration}
                activeTab={insightsTab}
                onTabChange={setInsightsTab}
                busy={work !== null}
                onQueryFiles={queryInsights}
                onRemoveFile={setRemoval}
                canOpenInFiles={canOpenInFiles}
                onOpenInFiles={onOpenLocation}
              />
            ) : null}

            {view === 'empty' ? (
              <EmptyFoldersView
                results={results}
                busy={work !== null}
                onRemove={setRemoval}
                canOpenInFiles={canOpenInFiles}
                onOpenInFiles={onOpenLocation}
              />
            ) : null}

            {view === 'duplicates' ? (
              <DuplicatesView
                results={results}
                busy={work !== null}
                verifyingSize={verifyingSize}
                progress={progress}
                onVerify={(size) => void verify(size)}
                onCancelVerify={cancelVerification}
                onRemove={setRemoval}
                canOpenInFiles={canOpenInFiles}
                onOpenInFiles={onOpenLocation}
              />
            ) : null}
          </div>
        </>
      ) : (
        <>
          <div className="workspace__topbar ft-topbar">
            <div className="ft-topbar__left">
              <h1 className="ft-topbar__title">{meta.title}</h1>
            </div>
          </div>

          <div className="ft-body">
            {error ? <div className="notice notice--error ft-notice" role="alert">{error}</div> : null}
            {notice ? <div className="notice notice--info ft-notice" role="status">{notice}</div> : null}

            <section className="ft-setup" aria-label={meta.title}>
              <div className="ft-setup__intro">
                <span className={`ft-setup__icon ft-setup__icon--${meta.tone}`} aria-hidden="true">
                  <ToolIcon size={18} strokeWidth={1.85} />
                </span>
                <p>{meta.description}</p>
              </div>

              <div className="ft-scope-card">
                <ScanScopePicker
                  mounts={mounts}
                  mountsLoading={mountsLoading}
                  sharedUnavailable={sharedUnavailable}
                  selectedMounts={selectedMounts}
                  onToggleMount={toggleMount}
                  onSelectAllOnline={selectAllOnline}
                  onSelectPrimaryOnly={selectPrimaryOnly}
                  onRefreshMounts={refreshMounts}
                  canScopeToFolder={canScopeToFolder}
                  currentPath={currentPath}
                  onlyCurrentFolder={onlyCurrentFolder}
                  onOnlyCurrentFolderChange={setOnlyCurrentFolder}
                  busy={work !== null || batchRenameProgress !== null}
                />

                <div className="ft-scope-card__footer">
                  <p className="ft-scope-card__note">
                    一次扫描后，空间占用、存储洞察、空文件夹与重复文件将共用同一份结果；优先复用本地目录缓存，自动跳过保险箱与分卷包。
                  </p>
                  <div className="ft-scope-card__actions">
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={!canStartScan}
                      onClick={() => triggerScan(true)}
                    >
                      <CloudDownload size={14} strokeWidth={1.85} aria-hidden="true" />
                      强制从云端扫描
                    </button>
                    <button
                      className="primary-button"
                      type="button"
                      disabled={!canStartScan}
                      onClick={() => triggerScan(false)}
                    >
                      <ScanSearch size={14} strokeWidth={1.9} aria-hidden="true" />
                      开始扫描
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </>
      )}

      {scopeModalOpen ? (
        <Modal
          title="调整扫描范围"
          wide
          actionLabel="重新扫描"
          actionDisabled={!canStartScan}
          onAction={() => triggerScan(false)}
          secondaryActionLabel="强制从云端扫描"
          secondaryActionDisabled={!canStartScan}
          onSecondaryAction={() => triggerScan(true)}
          onClose={() => setScopeModalOpen(false)}
        >
          <div className="ft-scope-modal">
            <ScanScopePicker
              mounts={mounts}
              mountsLoading={mountsLoading}
              sharedUnavailable={sharedUnavailable}
              selectedMounts={selectedMounts}
              onToggleMount={toggleMount}
              onSelectAllOnline={selectAllOnline}
              onSelectPrimaryOnly={selectPrimaryOnly}
              onRefreshMounts={refreshMounts}
              canScopeToFolder={canScopeToFolder}
              currentPath={currentPath}
              onlyCurrentFolder={onlyCurrentFolder}
              onOnlyCurrentFolderChange={setOnlyCurrentFolder}
              busy={work !== null || batchRenameProgress !== null}
              compact
            />

            {results ? (
              <p className="ft-scope-modal__note">
                <span>
                  {results.cachedFolders > 0
                    ? `上次扫描已复用 ${results.cachedFolders} 个缓存文件夹。`
                    : '重新扫描将优先复用本地目录缓存。'}
                </span>
                {summary?.hasIncompleteRoot ? (
                  <span>{' '}上次扫描中部分目录无法读取或受到保护。</span>
                ) : null}
              </p>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {renderDeleteModal()}
    </main>
  )
}
