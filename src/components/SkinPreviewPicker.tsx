import { Check, Layers, Sparkles } from 'lucide-react'
import { skins, type SkinId } from '../theme'

interface SkinPreviewPickerProps {
  readonly value: SkinId
  readonly onChange: (skin: SkinId) => void
  readonly compact?: boolean
}

export function SkinPreviewPicker({ value, onChange, compact = false }: SkinPreviewPickerProps) {
  return (
    <div
      className={`skin-picker${compact ? ' skin-picker--compact' : ''}`}
      role="radiogroup"
      aria-label="界面皮肤"
    >
      {skins.map((skin) => {
        const selected = skin.id === value
        const isAurora = skin.id === 'aurora'

        return (
          <button
            key={skin.id}
            type="button"
            role="radio"
            aria-checked={selected}
            className={`skin-card${selected ? ' skin-card--selected' : ''} skin-card--${skin.id}`}
            onClick={() => onChange(skin.id)}
          >
            <div className={`skin-card__preview skin-card__preview--${skin.id}`} aria-hidden="true">
              {isAurora ? <span className="skin-mini__silk" /> : null}
              <div className="skin-mini__window">
                <div className="skin-mini__titlebar">
                  <span className="skin-mini__brand-dot" />
                  <span className="skin-mini__brand-line" />
                  <span className="skin-mini__win-dots">
                    <i />
                    <i />
                    <i />
                  </span>
                </div>

                <div className="skin-mini__body">
                  <div className="skin-mini__sidebar">
                    <span className="skin-mini__nav skin-mini__nav--active" />
                    <span className="skin-mini__nav" />
                    <span className="skin-mini__nav" />
                    <div className="skin-mini__quota">
                      <span className="skin-mini__quota-label" />
                      <span className="skin-mini__quota-track">
                        <span className="skin-mini__quota-fill" />
                      </span>
                    </div>
                  </div>

                  <div className="skin-mini__sheet">
                    <div className="skin-mini__topbar">
                      <span className="skin-mini__crumb" />
                      <span className="skin-mini__crumb" />
                    </div>
                    <div className="skin-mini__topbar">
                      <span className="skin-mini__bar skin-mini__bar--md" />
                      <span className="skin-mini__cta" />
                    </div>
                    <div className="skin-mini__rows">
                      <div className="skin-mini__row skin-mini__row--selected">
                        <span className="skin-mini__icon skin-mini__icon--folder" />
                        <span className="skin-mini__bar skin-mini__bar--lg" />
                        <span className="skin-mini__bar skin-mini__bar--sm" />
                      </div>
                      <div className="skin-mini__row">
                        <span className="skin-mini__icon skin-mini__icon--doc" />
                        <span className="skin-mini__bar skin-mini__bar--md" />
                        <span className="skin-mini__bar skin-mini__bar--xs" />
                      </div>
                      <div className="skin-mini__row">
                        <span className="skin-mini__icon skin-mini__icon--img" />
                        <span className="skin-mini__bar skin-mini__bar--lg" />
                        <span className="skin-mini__bar skin-mini__bar--xs" />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="skin-card__meta">
              <div className="skin-card__heading">
                <span className="skin-card__title-group">
                  {isAurora ? (
                    <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <Layers size={14} strokeWidth={1.9} aria-hidden="true" />
                  )}
                  <strong>{skin.label}</strong>
                  <span className={`skin-card__badge${isAurora ? ' skin-card__badge--aurora' : ''}`}>
                    {skin.badge}
                  </span>
                </span>
                <span className="skin-card__check" aria-hidden="true">
                  {selected ? <Check size={13} strokeWidth={2.5} /> : null}
                </span>
              </div>
              <p className="skin-card__desc">{skin.description}</p>
              {!compact ? (
                <div className="skin-card__tags" aria-hidden="true">
                  {skin.tags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </div>
              ) : null}
            </div>
          </button>
        )
      })}
    </div>
  )
}
