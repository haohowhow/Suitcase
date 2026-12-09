import { Folder, KeyRound, Lock, LockOpen } from 'lucide-react'
import type { VaultSummary } from '../../types/backend'

interface VaultCardProps {
  readonly vault: VaultSummary
  readonly busy: boolean
  readonly onKeyPrompt: (kind: 'unlock' | 'export' | 'remove', vault: VaultSummary) => void
  readonly onOpen: (id: string) => void
  readonly onLock: (id: string) => void
}

export function VaultCard({ vault, busy, onKeyPrompt, onOpen, onLock }: VaultCardProps) {
  return (
    <article className="vault-card">
      <div className="vault-card__info">
        <span
          className={`vault-card__icon${vault.locked ? '' : ' vault-card__icon--unlocked'}`}
          aria-hidden="true"
        >
          {vault.locked ? (
            <Lock size={17} strokeWidth={1.85} />
          ) : (
            <LockOpen size={17} strokeWidth={1.85} />
          )}
        </span>
        <div className="vault-card__meta">
          <strong translate="no">{vault.name}</strong>
          <span
            className={`vault-status-pill${vault.locked ? '' : ' vault-status-pill--unlocked'}`}
          >
            {vault.locked
              ? '已锁定'
              : `已解锁 · ${Math.round(vault.autoLockSeconds / 60)} 分钟无操作后自动锁定`}
          </span>
        </div>
      </div>
      <div className="vault-card__actions">
        {vault.locked ? (
          <button
            className="primary-button"
            type="button"
            disabled={busy}
            onClick={() => onKeyPrompt('unlock', vault)}
          >
            <KeyRound size={14} strokeWidth={1.8} />
            解锁
          </button>
        ) : (
          <>
            <button
              className="primary-button"
              type="button"
              disabled={busy}
              onClick={() => onOpen(vault.id)}
            >
              <Folder size={14} strokeWidth={1.8} />
              打开
            </button>
            <button
              className="secondary-button"
              type="button"
              disabled={busy}
              onClick={() => onLock(vault.id)}
            >
              <Lock size={14} strokeWidth={1.8} />
              锁定
            </button>
          </>
        )}
        <button
          className="secondary-button"
          type="button"
          disabled={busy}
          onClick={() => onKeyPrompt('export', vault)}
        >
          导出配置
        </button>
        <button
          className="danger-button"
          type="button"
          disabled={busy}
          onClick={() => onKeyPrompt('remove', vault)}
        >
          移除
        </button>
      </div>
    </article>
  )
}
