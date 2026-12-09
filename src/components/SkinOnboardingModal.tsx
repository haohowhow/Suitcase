import type { CSSProperties } from 'react'
import { themes, type SkinId, type ThemeId } from '../theme'
import { Modal } from './Modal'
import { SkinPreviewPicker } from './SkinPreviewPicker'

interface SkinOnboardingModalProps {
  readonly skinId: SkinId
  readonly themeId: ThemeId
  readonly onSelectSkin: (skin: SkinId) => void
  readonly onSelectTheme: (theme: ThemeId) => void
  readonly onConfirm: () => void
}

export function SkinOnboardingModal({
  skinId,
  themeId,
  onSelectSkin,
  onSelectTheme,
  onConfirm,
}: SkinOnboardingModalProps) {
  return (
    <Modal
      title="选择你的界面风格"
      actionLabel="开始使用"
      wide
      className="modal--skin-onboarding"
      onClose={onConfirm}
      onAction={onConfirm}
    >
      <div className="skin-onboarding">
        <p className="skin-onboarding__intro">
          首次启动可先挑选喜欢的界面皮肤，点击卡片即可实时预览效果，之后随时可在「设置 → 外观」或窗口标题栏切换。
        </p>

        <SkinPreviewPicker value={skinId} onChange={onSelectSkin} />

        <div className="skin-onboarding__accents">
          <span>搭配强调色</span>
          <div className="settings-theme-swatches" role="radiogroup" aria-label="强调色">
            {themes.map((theme) => {
              const selected = theme.id === themeId
              return (
                <button
                  key={theme.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={theme.label}
                  title={theme.label}
                  className={`settings-theme-swatch${selected ? ' settings-theme-swatch--selected' : ''}`}
                  style={{ '--swatch-color': theme.accent, background: theme.accent } as CSSProperties}
                  onClick={() => onSelectTheme(theme.id)}
                />
              )
            })}
          </div>
        </div>
      </div>
    </Modal>
  )
}
