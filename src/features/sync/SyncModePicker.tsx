import { Cloud, FolderSync } from 'lucide-react'
import type { NativeSyncCapability, SyncMode } from '../../types/backend'

interface SyncModePickerProps {
  readonly syncMode: SyncMode
  readonly nativeCapability: NativeSyncCapability | null
  readonly busy: boolean
  readonly onChange: (mode: SyncMode) => void
}

export function SyncModePicker({ syncMode, nativeCapability, busy, onChange }: SyncModePickerProps) {
  return (
    <div className="sync-wizard__step">
      <span className="sync-wizard__label">1. 选择同步模式</span>
      <div className="sync-mode-grid" role="radiogroup" aria-label="同步模式">
        <button
          type="button"
          role="radio"
          aria-checked={syncMode === 'classic'}
          className={`sync-mode-card${syncMode === 'classic' ? ' sync-mode-card--selected' : ''}`}
          disabled={busy}
          onClick={() => onChange('classic')}
        >
          <span className="sync-mode-card__icon" aria-hidden="true">
            <FolderSync size={17} strokeWidth={1.85} />
          </span>
          <span className="sync-mode-card__copy">
            <strong>经典同步</strong>
            <small>完整保存文件到本机，断网也能随时打开。</small>
          </span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={syncMode === 'onDemand'}
          className={`sync-mode-card${syncMode === 'onDemand' ? ' sync-mode-card--selected' : ''}`}
          disabled={busy || nativeCapability?.supported === false}
          onClick={() => onChange('onDemand')}
        >
          <span className="sync-mode-card__icon" aria-hidden="true">
            <Cloud size={17} strokeWidth={1.85} />
          </span>
          <span className="sync-mode-card__copy">
            <strong>按需同步（预览）</strong>
            <small>在资源管理器中显示全部云端文件，打开时再下载。</small>
          </span>
        </button>
      </div>
      {nativeCapability?.supported === false ? (
        <p className="sync-wizard__hint sync-wizard__hint--warn">
          {nativeCapability.reason || '此 Windows 版本不支持按需同步。'}
        </p>
      ) : null}
    </div>
  )
}
