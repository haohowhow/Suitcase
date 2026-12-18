import { useEffect, useRef } from 'react'

// Keep the hint outside scrolling toolbars and the frosted workspace.
export function ToolbarHint() {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const hint = ref.current!
    let active: HTMLButtonElement | null = null
    let timer: number | undefined
    let observer: ResizeObserver | undefined
    const hide = () => {
      observer?.disconnect()
      window.clearTimeout(timer)
      active = null
      hint.hidden = true
    }
    const position = (button: HTMLButtonElement) => {
      const rect = button.getBoundingClientRect()
      const left = rect.left + (rect.width - hint.offsetWidth) / 2
      hint.style.left = `${Math.max(6, Math.min(left, innerWidth - hint.offsetWidth - 6))}px`
      hint.style.top = `${rect.bottom + hint.offsetHeight + 12 > innerHeight
        ? rect.top - hint.offsetHeight - 6 : rect.bottom + 6}px`
    }
    const show = (event: Event) => {
      if (!(event.target instanceof Element)) return
      const button = event.target.closest<HTMLButtonElement>('button')
      if (!button || !button.closest('.selection-toolbar, .top-actions, .workspace-search') ||
        button.closest('[role="menu"]') || (button.title && event.type !== 'focusin') || button === active) return
      hide()
      active = button
      timer = window.setTimeout(() => {
        if (!button.isConnected || button.getAttribute('aria-expanded') === 'true') return
        const label = button.title || button.getAttribute('aria-label') || button.textContent?.trim()
        if (!label) return
        const shortcut = button.dataset.key
        const key = shortcut === '空格' && document.documentElement.lang === 'en-US' ? 'Space' : shortcut
        hint.textContent = key ? `${label}   ${key}` : label
        hint.hidden = false
        position(button)
        if (typeof ResizeObserver !== 'undefined') {
          observer ??= new ResizeObserver(() => {
            if (!active?.isConnected || !active.getClientRects().length) hide()
            else position(active)
          })
          observer.observe(button)
        }
      }, event.type === 'focusin' ? 0 : 350)
    }
    const leave = (event: MouseEvent | FocusEvent) => {
      if (active && event.target instanceof Node && active.contains(event.target) &&
        !(event.relatedTarget instanceof Node && active.contains(event.relatedTarget))) hide()
    }
    const controller = new AbortController()
    const options = { signal: controller.signal, capture: true }
    document.addEventListener('mouseover', show, options)
    document.addEventListener('focusin', show, options)
    document.addEventListener('mouseout', leave, options)
    document.addEventListener('focusout', leave, options)
    document.addEventListener('pointerdown', hide, options)
    document.addEventListener('keydown', hide, options)
    document.addEventListener('scroll', hide, options)
    window.addEventListener('resize', () => {
      if (active && document.activeElement === active && !hint.hidden) position(active)
      else hide()
    }, options)
    window.addEventListener('blur', hide, { signal: controller.signal })
    return () => {
      controller.abort()
      hide()
    }
  }, [])

  return <div ref={ref} hidden role="tooltip" className="toolbar-hint" />
}
