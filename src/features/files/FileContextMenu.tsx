import { useLayoutEffect, useRef, type ReactNode } from 'react'

export interface FileMenuAction {
  label: string
  icon: ReactNode
  run: () => void
  disabled?: boolean
  danger?: boolean
  /** Shortcut hint shown on the right; hidden from assistive technology. */
  shortcut?: string
  /** Set for Chinese hint text (for example "空格") that the UI translation may rewrite. */
  shortcutTranslatable?: boolean
}

interface FileContextMenuProps {
  x: number
  y: number
  actions: FileMenuAction[]
  onClose: () => void
}

export function FileContextMenu({ x, y, actions, onClose }: FileContextMenuProps) {
  const menu = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = menu.current
    if (!element) return
    const previousFocus = document.activeElement
    const { width, height } = element.getBoundingClientRect()
    element.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`
    element.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !element.contains(event.target)) onClose()
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', onClose)
      if (element.contains(document.activeElement) && previousFocus instanceof HTMLElement) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [onClose, x, y])

  return (
    <div ref={menu} role="menu" className="new-menu file-context-menu" aria-label="项目操作"
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') event.preventDefault()
          event.stopPropagation()
          onClose()
          return
        }
        const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
        if (!buttons.length) return
        const current = buttons.findIndex((button) => button === document.activeElement)
        const next = {
          ArrowDown: (current + 1) % buttons.length,
          ArrowUp: (current + buttons.length - 1) % buttons.length,
          Home: 0,
          End: buttons.length - 1,
        }[event.key]
        if (next === undefined) return
        event.preventDefault()
        buttons[next]?.focus()
      }}>
      {actions.map((action) => (
        <button key={action.label} type="button" role="menuitem" tabIndex={-1} disabled={action.disabled}
          className={action.danger ? 'file-context-menu__danger' : undefined}
          onClick={() => {
            onClose()
            action.run()
          }}>
          {action.icon}{action.label}
          {action.shortcut ? (
            <kbd className="file-context-menu__shortcut" aria-hidden="true"
              translate={action.shortcutTranslatable ? undefined : 'no'}>{action.shortcut}</kbd>
          ) : null}
        </button>
      ))}
    </div>
  )
}
