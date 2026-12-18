import {
  ArrowDownToLine,
  ChartColumn,
  ChevronDown,
  ChevronRight,
  Clock3,
  Cloud,
  CopyCheck,
  FilePenLine,
  Folder,
  FolderSync,
  FolderX,
  HelpCircle,
  Keyboard,
  LockKeyhole,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  PieChart,
  PinOff,
  Settings,
  Share2,
  Trash2,
} from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import { useGlidingIndicator } from '../hooks/useGlidingIndicator'
import type { FavoriteFolder } from '../types/backend'
import type { FileToolId } from '../types/fileTools'
import { formatStorageMegabytes } from '../utils/format'

export type NavView = 'files' | 'recent' | 'shared' | 'trash' | 'sync' | 'vault' | 'places' | 'fileTools'

const fileItems: ReadonlyArray<{ readonly id: NavView; readonly label: string; readonly icon: typeof Folder; readonly shortcut: string }> = [
  { id: 'files', label: '我的文件', icon: Folder, shortcut: 'Ctrl+1' },
  { id: 'recent', label: '最近的文件', icon: Clock3, shortcut: 'Ctrl+2' },
  { id: 'shared', label: '共享', icon: Share2, shortcut: 'Ctrl+3' },
  { id: 'trash', label: '回收站', icon: Trash2, shortcut: 'Ctrl+4' },
]

const storageSyncItems: ReadonlyArray<{ readonly id: NavView; readonly label: string; readonly icon: typeof FolderSync; readonly shortcut: string }> = [
  { id: 'sync', label: '同步', icon: FolderSync, shortcut: 'Ctrl+5' },
  { id: 'vault', label: '私人保险箱', icon: LockKeyhole, shortcut: 'Ctrl+6' },
  { id: 'places', label: '存储位置', icon: Cloud, shortcut: 'Ctrl+7' },
]

const fileToolItems: ReadonlyArray<{ readonly id: FileToolId; readonly label: string; readonly icon: typeof PieChart }> = [
  { id: 'usage', label: '空间占用', icon: PieChart },
  { id: 'insights', label: '存储洞察', icon: ChartColumn },
  { id: 'empty', label: '空文件夹', icon: FolderX },
  { id: 'duplicates', label: '重复文件', icon: CopyCheck },
  { id: 'rename', label: '批量重命名', icon: FilePenLine },
]

export interface FileToolsSidebarBadges {
  readonly empty?: number
  readonly duplicates?: number
}

interface AppSidebarProps {
  readonly activeView: NavView
  readonly onSelect: (view: NavView) => void
  readonly activeFileTool?: FileToolId
  readonly onSelectFileTool?: (tool: FileToolId) => void
  readonly fileToolsBadges?: FileToolsSidebarBadges
  readonly favoriteFolders?: readonly FavoriteFolder[]
  readonly activeFavoriteLocation?: { readonly mountId: string; readonly path: string }
  readonly onOpenFavoriteFolder?: (mountId: string, path: string) => void
  readonly onRemoveFavoriteFolder?: (folder: FavoriteFolder) => void
  readonly transferVisible: boolean
  readonly activeTransferCount: number
  readonly onToggleTransfers: () => void
  readonly syncActiveCount: number
  readonly syncIssueCount: number
  readonly fileToolsActive?: boolean
  readonly mountCount: number
  readonly onSettingsClick: () => void
  readonly onLogoutClick: () => void
  readonly onHelpClick: () => void
  readonly onShortcutsClick?: () => void
  readonly storageName: string
  readonly storageUsed: number | null
  readonly storageTotal: number | null
}

export const AppSidebar = memo(function AppSidebar({
  activeView,
  onSelect,
  activeFileTool = 'usage',
  onSelectFileTool,
  fileToolsBadges,
  favoriteFolders = [],
  activeFavoriteLocation,
  onOpenFavoriteFolder,
  onRemoveFavoriteFolder,
  transferVisible,
  activeTransferCount,
  onToggleTransfers,
  syncActiveCount,
  syncIssueCount,
  fileToolsActive = false,
  mountCount,
  onSettingsClick,
  onLogoutClick,
  onHelpClick,
  onShortcutsClick,
  storageName,
  storageUsed,
  storageTotal,
}: AppSidebarProps) {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.('(max-width: 920px)').matches ?? false)
  const [manualCollapse, setManualCollapse] = useState<boolean | null>(null)
  const collapsed = manualCollapse ?? narrow
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose
  const toggleLabel = collapsed ? '展开侧边栏' : '收起侧边栏'

  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 920px)')
    if (!query) return
    const update = () => setNarrow(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  const [fileToolsOpen, setFileToolsOpen] = useState(true)
  const {
    containerRef: scrollRef,
    indicatorRef: glidePillRef,
    remeasure: remeasureGlide,
  } = useGlidingIndicator<HTMLDivElement>(
    '.nav-item--active',
    `${collapsed}:${activeView}:${activeFileTool}:${activeFavoriteLocation?.mountId ?? ''}:${activeFavoriteLocation?.path ?? ''}:${favoriteFolders.length}:${fileToolsOpen}`,
  )

  const storagePercent = storageUsed !== null && storageTotal !== null && storageTotal > 0
    ? Math.min(100, Math.max(0, (storageUsed / storageTotal) * 100))
    : 0

  return (
    <aside className="sidebar" data-collapsed={collapsed} aria-label="主导航">
      <div className="sidebar__header">
        <p className="sidebar__section-label">文件</p>
        <button
          className="sidebar__toggle"
          type="button"
          title={toggleLabel}
          aria-label={toggleLabel}
          aria-expanded={!collapsed}
          onClick={() => setManualCollapse(!collapsed)}
        >
          <ToggleIcon size={17} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div ref={scrollRef} className="sidebar__scroll">
        <span ref={glidePillRef} className="nav-glide-pill" aria-hidden="true" />
        <div className="sidebar__section sidebar__section--first">
          <nav className="sidebar__nav" aria-label="文件导航">
            {fileItems.map(({ id, label, icon: Icon, shortcut }) => (
              <button
                className={`nav-item${activeView === id ? ' nav-item--active' : ''}`}
                key={id}
                type="button"
                title={`${label} (${shortcut})`}
                onClick={() => onSelect(id)}
                aria-current={activeView === id ? 'page' : undefined}
              >
                <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                <span className="nav-item__label">{label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className={`sidebar__section sidebar__section--favorites${favoriteFolders.length === 0 ? ' sidebar__section--empty' : ''}`}>
          <p className="sidebar__section-label">收藏夹</p>
          {favoriteFolders.length === 0 ? (
            <p className="sidebar__favorites-empty">固定常用文件夹，以便快速访问</p>
          ) : (
            <nav className="sidebar__nav" aria-label="收藏夹导航">
              {favoriteFolders.map((folder) => {
                const active = activeView === 'files'
                  && activeFavoriteLocation?.mountId === folder.mountId
                  && activeFavoriteLocation.path === folder.path
                return (
                  <div className={`sidebar__favorite${active ? ' sidebar__favorite--active' : ''}`} key={`${folder.mountId}:${folder.path}`}>
                    <button
                      className={`nav-item nav-item--favorite${active ? ' nav-item--active' : ''}`}
                      type="button"
                      title={folder.path}
                      onClick={() => onOpenFavoriteFolder?.(folder.mountId, folder.path)}
                      aria-label={folder.name}
                      aria-current={active ? 'page' : undefined}
                    >
                      <Folder size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span className="nav-item__label" translate="no">{folder.name}</span>
                    </button>
                    {onRemoveFavoriteFolder ? (
                      <button
                        className="sidebar__favorite-remove"
                        type="button"
                        aria-label={`取消固定 ${folder.name}`}
                        title={folder.path}
                        onClick={() => onRemoveFavoriteFolder(folder)}
                      >
                        <PinOff size={13} strokeWidth={1.8} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </nav>
          )}
        </div>

        <div className="sidebar__section">
          <p className="sidebar__section-label">存储与同步</p>
          <nav className="sidebar__nav" aria-label="存储与同步导航">
            {storageSyncItems.map(({ id, label, icon: Icon, shortcut }) => {
              const showSyncIssues = id === 'sync' && syncIssueCount > 0
              const showSyncActive = id === 'sync' && syncIssueCount === 0 && syncActiveCount > 0
              const showMountCount = id === 'places' && mountCount > 1
              return (
                <button
                  className={`nav-item${activeView === id ? ' nav-item--active' : ''}`}
                  key={id}
                  type="button"
                  title={`${label} (${shortcut})`}
                  onClick={() => onSelect(id)}
                  aria-current={activeView === id ? 'page' : undefined}
                >
                  <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="nav-item__label">{label}</span>
                  {showSyncIssues ? (
                    <span className="nav-badge nav-badge--warning" aria-label={`${syncIssueCount} 个同步问题`}>
                      {syncIssueCount}
                    </span>
                  ) : showSyncActive ? (
                    <span className="nav-dot nav-dot--active" aria-label="正在同步" />
                  ) : showMountCount ? (
                    <span className="nav-badge nav-badge--muted">{mountCount}</span>
                  ) : null}
                </button>
              )
            })}
          </nav>
        </div>

        <div className={`sidebar__section sidebar__section--tools${fileToolsOpen ? '' : ' sidebar__section--collapsed'}`}>
          <button
            type="button"
            className={`sidebar__section-toggle${!fileToolsOpen && activeView === 'fileTools' ? ' sidebar__section-toggle--active' : ''}`}
            aria-expanded={fileToolsOpen}
            title="文件工具 (Ctrl+8)"
            onClick={() => setFileToolsOpen((open) => !open)}
          >
            <span>文件工具</span>
            <span className="sidebar__section-toggle-meta">
              {fileToolsActive ? (
                <span className="nav-dot nav-dot--active" aria-label="文件工具正在扫描" />
              ) : null}
              <ChevronDown className="sidebar__chevron" size={13} strokeWidth={2} aria-hidden="true" />
            </span>
          </button>

          <div className="sidebar__collapsible" onTransitionEnd={remeasureGlide}>
            <div className="sidebar__collapsible-inner">
              <nav className="sidebar__nav" aria-label="文件工具导航">
                {fileToolItems.map(({ id, label, icon: Icon }) => {
                  const isActive = activeView === 'fileTools' && activeFileTool === id
                  const badgeCount = id === 'empty'
                    ? (fileToolsBadges?.empty ?? 0)
                    : id === 'duplicates'
                      ? (fileToolsBadges?.duplicates ?? 0)
                      : 0
                  return (
                    <button
                      className={`nav-item nav-item--tool${isActive ? ' nav-item--active' : ''}`}
                      key={id}
                      type="button"
                      title={label}
                      onClick={() => {
                        if (onSelectFileTool) {
                          onSelectFileTool(id)
                        } else {
                          onSelect('fileTools')
                        }
                      }}
                      aria-current={isActive ? 'page' : undefined}
                    >
                      <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span className="nav-item__label">{label}</span>
                      {badgeCount > 0 ? (
                        <span className="nav-badge nav-badge--muted">{badgeCount}</span>
                      ) : null}
                    </button>
                  )
                })}
              </nav>
            </div>
          </div>
        </div>
      </div>

      <div className="sidebar__footer">
        <button
          className={`nav-item sidebar__transfer-toggle${transferVisible ? ' sidebar__transfer-toggle--open' : ''}`}
          type="button"
          title={transferVisible ? '收起传输面板 (Ctrl+J)' : '打开传输面板 (Ctrl+J)'}
          aria-label={activeTransferCount > 0 ? `传输队列，${activeTransferCount} 项进行中` : '传输队列'}
          aria-pressed={transferVisible}
          onClick={onToggleTransfers}
        >
          <ArrowDownToLine size={16} strokeWidth={1.8} aria-hidden="true" />
          <span className="nav-item__label">传输队列</span>
          {activeTransferCount > 0 ? (
            <span className="nav-badge nav-badge--accent">{activeTransferCount}</span>
          ) : null}
        </button>

        <button
          className={`storage storage--button${activeView === 'places' ? ' storage--active' : ''}`}
          type="button"
          title="查看已连接存储"
          onClick={() => onSelect('places')}
        >
          <div className="storage__head">
            <span translate={storageName ? 'no' : undefined}>{storageName || '存储空间'}</span>
            {storageTotal !== null && storageTotal > 0 ? (
              <em>{storagePercent.toFixed(0)}%</em>
            ) : (
              <ChevronRight size={13} strokeWidth={2} aria-hidden="true" />
            )}
          </div>
          <div className="storage__track" aria-label={`已使用 ${storagePercent.toFixed(1)}% 存储空间`}>
            <span style={{ width: `${storagePercent}%` }} />
          </div>
          <small>
            {storageTotal !== null && storageTotal > 0
              ? `已使用 ${formatStorageMegabytes(storageUsed)} / ${formatStorageMegabytes(storageTotal)}`
              : '容量信息不可用'}
          </small>
        </button>

        <div className="sidebar__footer-actions">
          <button className="footer-link footer-link--primary" type="button" title="设置 (Ctrl+,)" onClick={onSettingsClick}>
            <Settings size={15} strokeWidth={1.75} aria-hidden="true" />
            <span className="footer-link__label">设置</span>
          </button>
          {onShortcutsClick ? (
            <button
              className="footer-icon-button"
              type="button"
              aria-label="快捷键"
              title="快捷键 (Ctrl+/)"
              onClick={onShortcutsClick}
            >
              <Keyboard size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          ) : null}
          <button
            className="footer-icon-button"
            type="button"
            aria-label="帮助与反馈"
            title="帮助与反馈"
            onClick={onHelpClick}
          >
            <HelpCircle size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <button
            className="footer-icon-button"
            type="button"
            aria-label="退出登录"
            title="退出登录"
            onClick={onLogoutClick}
          >
            <LogOut size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>
    </aside>
  )
})
