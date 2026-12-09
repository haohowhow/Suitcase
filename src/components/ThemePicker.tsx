import { Check } from 'lucide-react'
import type { CSSProperties } from 'react'
import { themes, type SkinId, type ThemeId } from '../theme'
import { SkinPreviewPicker } from './SkinPreviewPicker'

interface ThemePickerProps {
  value: ThemeId
  onChange: (theme: ThemeId) => void
  skinId?: SkinId
  onSkinChange?: (skin: SkinId) => void
}

export function ThemePicker({ value, onChange, skinId, onSkinChange }: ThemePickerProps) {
  return (
    <div className="theme-picker">
      {skinId && onSkinChange ? (
        <div className="theme-picker__skin-section">
          <p className="theme-picker__intro">选择界面皮肤风格，可实时切换。</p>
          <SkinPreviewPicker value={skinId} onChange={onSkinChange} compact />
        </div>
      ) : null}

      <p className="theme-picker__intro">选择应用的界面强调色。</p>
      <div className="theme-picker__grid" role="radiogroup" aria-label="颜色主题">
        {themes.map((theme) => {
          const selected = theme.id === value
          const style = { '--theme-swatch': theme.accent } as CSSProperties

          return (
            <button
              className={`theme-option${selected ? ' theme-option--selected' : ''}`}
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => onChange(theme.id)}
              style={style}
            >
              <span className="theme-option__swatch" aria-hidden="true" />
              <span className="theme-option__label">{theme.label}</span>
              <span className="theme-option__check" aria-hidden="true">
                {selected ? <Check size={15} strokeWidth={2.4} /> : null}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
