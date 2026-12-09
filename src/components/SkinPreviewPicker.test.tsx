import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SkinOnboardingModal } from './SkinOnboardingModal'
import { SkinPreviewPicker } from './SkinPreviewPicker'
import { TitleBar } from './TitleBar'

describe('SkinPreviewPicker', () => {
  it('renders miniature previews for both skins and triggers selection changes', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()

    const { container } = render(<SkinPreviewPicker value="classic" onChange={onChange} />)

    expect(container.querySelector('.skin-card__preview--classic')).not.toBeNull()
    expect(container.querySelector('.skin-card__preview--aurora')).not.toBeNull()

    const classicRadio = screen.getByRole('radio', { name: /素雅经典/ })
    const auroraRadio = screen.getByRole('radio', { name: /琉璃光影/ })
    expect(classicRadio.getAttribute('aria-checked')).toBe('true')
    expect(auroraRadio.getAttribute('aria-checked')).toBe('false')

    await user.click(auroraRadio)
    expect(onChange).toHaveBeenCalledWith('aurora')
  })
})

describe('SkinOnboardingModal', () => {
  it('allows switching skin and accent color live and confirming selection', async () => {
    const user = userEvent.setup()
    const onSelectSkin = vi.fn()
    const onSelectTheme = vi.fn()
    const onConfirm = vi.fn()

    render(
      <SkinOnboardingModal
        skinId="classic"
        themeId="koofr"
        onSelectSkin={onSelectSkin}
        onSelectTheme={onSelectTheme}
        onConfirm={onConfirm}
      />,
    )

    expect(screen.getByRole('heading', { name: '选择你的界面风格' })).not.toBeNull()

    await user.click(screen.getByRole('radio', { name: /琉璃光影/ }))
    expect(onSelectSkin).toHaveBeenCalledWith('aurora')

    await user.click(screen.getByRole('radio', { name: '海湾蓝' }))
    expect(onSelectTheme).toHaveBeenCalledWith('ocean')

    await user.click(screen.getByRole('button', { name: '开始使用' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})

describe('TitleBar segmented skin switcher', () => {
  it('switches between classic and aurora skins without clicking the already active option', async () => {
    const user = userEvent.setup()
    const onSelectSkin = vi.fn()

    render(<TitleBar skinId="classic" onSelectSkin={onSelectSkin} />)

    const classicBtn = screen.getByRole('button', { name: '素雅' })
    const auroraBtn = screen.getByRole('button', { name: '琉璃' })
    expect(classicBtn.getAttribute('aria-pressed')).toBe('true')
    expect(auroraBtn.getAttribute('aria-pressed')).toBe('false')

    await user.click(classicBtn)
    expect(onSelectSkin).not.toHaveBeenCalled()

    await user.click(auroraBtn)
    expect(onSelectSkin).toHaveBeenCalledExactlyOnceWith('aurora')
  })
})
