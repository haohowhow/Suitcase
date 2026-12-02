import {
  Check,
  Cloud,
  Database,
  Folder,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react'
import type { FileToolsMount } from '../../types/fileTools'

interface ScanScopePickerProps {
  readonly mounts: readonly FileToolsMount[]
  readonly mountsLoading: boolean
  readonly sharedUnavailable: boolean
  readonly selectedMounts: readonly string[]
  readonly onToggleMount: (mountId: string, checked: boolean) => void
  readonly onSelectAllOnline: () => void
  readonly onSelectPrimaryOnly: () => void
  readonly onRefreshMounts: () => void
  readonly canScopeToFolder: boolean
  readonly currentPath: string
  readonly onlyCurrentFolder: boolean
  readonly onOnlyCurrentFolderChange: (checked: boolean) => void
  readonly busy: boolean
  readonly compact?: boolean
}

export function ScanScopePicker({
  mounts,
  mountsLoading,
  sharedUnavailable,
  selectedMounts,
  onToggleMount,
  onSelectAllOnline,
  onSelectPrimaryOnly,
  onRefreshMounts,
  canScopeToFolder,
  currentPath,
  onlyCurrentFolder,
  onOnlyCurrentFolderChange,
  busy,
  compact = false,
}: ScanScopePickerProps) {
  const onlineMounts = mounts.filter((mount) => mount.online)
  const hasPrimaryOnline = onlineMounts.some((mount) => mount.primary)
  const allOnlineSelected = onlineMounts.length > 0 && selectedMounts.length === onlineMounts.length
  const primaryOnlySelected = hasPrimaryOnline
    && selectedMounts.length === onlineMounts.filter((mount) => mount.primary).length
    && selectedMounts.every((id) => onlineMounts.some((mount) => mount.id === id && mount.primary))

  return (
    <div
      className={`ft-scope-picker${compact ? ' ft-scope-picker--compact' : ''}`}
      role="region"
      aria-label="扫描范围"
    >
      <div className="ft-scope-picker__header">
        <div className="ft-scope-picker__title">
          <h2>扫描范围</h2>
          <span className="ft-scope-picker__count">
            已选 {selectedMounts.length} / {onlineMounts.length} 个在线位置
          </span>
        </div>

        <div className="ft-scope-picker__controls">
          {onlineMounts.length > 1 ? (
            <div className="ft-scope-presets" role="group" aria-label="快捷选择范围">
              <button
                type="button"
                className={`sync-filter-chip${allOnlineSelected ? ' sync-filter-chip--active' : ''}`}
                disabled={busy}
                onClick={onSelectAllOnline}
              >
                全部在线
              </button>
              {hasPrimaryOnline ? (
                <button
                  type="button"
                  className={`sync-filter-chip${primaryOnlySelected ? ' sync-filter-chip--active' : ''}`}
                  disabled={busy}
                  onClick={onSelectPrimaryOnly}
                >
                  仅主存储
                </button>
              ) : null}
            </div>
          ) : null}

          <button
            className="icon-button icon-button--bordered"
            type="button"
            title="刷新存储位置"
            aria-label="刷新存储位置"
            disabled={busy || mountsLoading}
            onClick={onRefreshMounts}
          >
            <RefreshCw className={mountsLoading ? 'icon-spin' : ''} size={14} strokeWidth={1.85} />
          </button>
        </div>
      </div>

      <div className="ft-scope-picker__content">
        {mountsLoading && mounts.length === 0 ? (
          <div className="ft-mounts-empty" role="status">
            <RefreshCw className="icon-spin" size={15} aria-hidden="true" />
            <span>正在读取存储位置…</span>
          </div>
        ) : mounts.length === 0 ? (
          <div className="ft-mounts-empty">
            <span>没有可用的存储位置</span>
          </div>
        ) : (
          <div className="ft-mount-grid">
            {mounts.map((mount) => {
              const checked = selectedMounts.includes(mount.id)
              const disabled = busy || !mount.online
              return (
                <label
                  key={mount.id}
                  className={`ft-mount-card${checked ? ' ft-mount-card--selected' : ''}${!mount.online ? ' ft-mount-card--offline' : ''}`}
                >
                  <input
                    type="checkbox"
                    className="ft-mount-card__input"
                    aria-label={mount.name}
                    checked={checked}
                    disabled={disabled}
                    onChange={(event) => onToggleMount(mount.id, event.currentTarget.checked)}
                  />
                  <span className={`ft-mount-card__check${checked ? ' ft-mount-card__check--checked' : ''}`} aria-hidden="true">
                    {checked ? <Check size={11} strokeWidth={2.8} /> : null}
                  </span>
                  <span className={`ft-mount-card__icon${mount.primary ? ' ft-mount-card__icon--primary' : ''}`} aria-hidden="true">
                    {mount.primary ? <Database size={15} strokeWidth={1.8} /> : <Cloud size={15} strokeWidth={1.8} />}
                  </span>
                  <span className="ft-mount-card__meta">
                    <span className="ft-mount-card__name-row">
                      <strong translate="no" title={mount.name}>{mount.name}</strong>
                      {mount.primary ? <span className="place-card__pill">主存储</span> : null}
                    </span>
                    <span className={`place-card__status${mount.online ? ' place-card__status--online' : ''}`}>
                      <span className="place-card__dot" aria-hidden="true" />
                      {mount.online ? (mount.primary ? '在线 · 支持清理' : '在线 · 仅供查看与核验') : '暂时离线'}
                    </span>
                  </span>
                </label>
              )
            })}
          </div>
        )}

        {canScopeToFolder ? (
          <label className={`ft-folder-scope${onlyCurrentFolder ? ' ft-folder-scope--active' : ''}`}>
            <input
              type="checkbox"
              className="ft-mount-card__input"
              checked={onlyCurrentFolder}
              disabled={busy}
              onChange={(event) => onOnlyCurrentFolderChange(event.currentTarget.checked)}
            />
            <span className={`ft-mount-card__check${onlyCurrentFolder ? ' ft-mount-card__check--checked' : ''}`} aria-hidden="true">
              {onlyCurrentFolder ? <Check size={11} strokeWidth={2.8} /> : null}
            </span>
            <Folder size={15} strokeWidth={1.8} className="ft-folder-scope__icon" aria-hidden="true" />
            <span className="ft-folder-scope__text">
              <span>仅扫描当前文件夹</span>
              <code className="ft-path-chip" translate="no" title={currentPath}>{currentPath}</code>
            </span>
          </label>
        ) : null}

        {sharedUnavailable ? (
          <div className="ft-scope-warning" role="status">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>共享目录列表暂时无法读取。</span>
          </div>
        ) : null}
      </div>
    </div>
  )
}
