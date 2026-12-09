import { Layers, Sparkles } from 'lucide-react'
import { memo } from 'react'
import { useGlidingIndicator } from '../hooks/useGlidingIndicator'
import { koofr } from '../services/koofr'
import type { SkinId } from '../theme'
import { BrandMark } from './BrandMark'

interface TitleBarProps {
  readonly skinId?: SkinId
  readonly onSelectSkin?: (skin: SkinId) => void
  readonly onToggleSkin?: () => void
}

export const TitleBar = memo(function TitleBar({
  skinId,
  onSelectSkin,
  onToggleSkin,
}: TitleBarProps) {
  const { containerRef, indicatorRef } = useGlidingIndicator<HTMLDivElement>(
    '.titlebar-skin-switch__item--active',
    skinId ?? 'classic',
  )

  const handleSelect = (nextSkin: SkinId) => {
    if (nextSkin === skinId) return
    if (onSelectSkin) onSelectSkin(nextSkin)
    else onToggleSkin?.()
  }

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar__drag-region" data-tauri-drag-region>
        <BrandMark compact />
      </div>
      {skinId && (onSelectSkin || onToggleSkin) ? (
        <div className="titlebar__actions" data-tauri-drag-region="false">
          <div
            ref={containerRef}
            className="titlebar-skin-switch"
            role="group"
            aria-label="界面皮肤"
          >
            <span ref={indicatorRef} className="titlebar-skin-switch__pill" aria-hidden="true" />
            <button
              type="button"
              className={`titlebar-skin-switch__item${skinId === 'classic' ? ' titlebar-skin-switch__item--active' : ''}`}
              aria-pressed={skinId === 'classic'}
              title="素雅经典"
              onClick={() => handleSelect('classic')}
            >
              <Layers size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>素雅</span>
            </button>
            <button
              type="button"
              className={`titlebar-skin-switch__item${skinId === 'aurora' ? ' titlebar-skin-switch__item--active' : ''}`}
              aria-pressed={skinId === 'aurora'}
              title="琉璃光影"
              onClick={() => handleSelect('aurora')}
            >
              <Sparkles size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>琉璃</span>
            </button>
          </div>
        </div>
      ) : null}
      <div className="window-controls" aria-label="窗口控件">
        <button type="button" aria-label="最小化窗口" title="最小化" onClick={() => koofr.runWindowCommand('minimize')}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
            <path d="M1 5h8" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
        <button type="button" aria-label="最大化或还原窗口" title="最大化或还原" onClick={() => koofr.runWindowCommand('toggleMaximize')}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
            <rect x="1.5" y="1.5" width="7" height="7" rx="0.5" fill="none" stroke="currentColor" strokeWidth="1" />
          </svg>
        </button>
        <button className="window-control--close" type="button" aria-label="关闭窗口" title="关闭" onClick={() => koofr.runWindowCommand('close')}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.1" />
          </svg>
        </button>
      </div>
    </header>
  )
})
