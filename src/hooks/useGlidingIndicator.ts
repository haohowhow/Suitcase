import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * Tracks the currently active element inside a scrollable/positioned container
 * and drives an overlay pill element via GPU transforms without triggering React re-renders.
 */
export function useGlidingIndicator<
  TContainer extends HTMLElement = HTMLElement,
  TIndicator extends HTMLElement = HTMLSpanElement,
>(activeSelector: string, layoutKey: string) {
  const containerRef = useRef<TContainer>(null)
  const indicatorRef = useRef<TIndicator>(null)
  const hasMeasuredRef = useRef(false)
  const rafRef = useRef<number | null>(null)

  const measure = useCallback(() => {
    const container = containerRef.current
    const indicator = indicatorRef.current
    if (!container || !indicator) return

    const active = container.querySelector<HTMLElement>(activeSelector)
    if (!active) {
      indicator.style.opacity = '0'
      container.removeAttribute('data-glide-active')
      return
    }

    const containerRect = container.getBoundingClientRect()
    const activeRect = active.getBoundingClientRect()
    if (
      containerRect.width <= 0
      || containerRect.height <= 0
      || activeRect.width <= 0
      || activeRect.height <= 0
    ) {
      indicator.style.opacity = '0'
      container.removeAttribute('data-glide-active')
      return
    }

    const x = Math.round((activeRect.left - containerRect.left + container.scrollLeft) * 10) / 10
    const y = Math.round((activeRect.top - containerRect.top + container.scrollTop) * 10) / 10
    const width = Math.round(activeRect.width * 10) / 10
    const height = Math.round(activeRect.height * 10) / 10

    if (!hasMeasuredRef.current) {
      indicator.setAttribute('data-ready', 'false')
    }
    indicator.style.width = `${width}px`
    indicator.style.height = `${height}px`
    indicator.style.transform = `translate3d(${x}px, ${y}px, 0)`
    indicator.style.opacity = '1'
    container.setAttribute('data-glide-active', 'true')

    if (!hasMeasuredRef.current) {
      hasMeasuredRef.current = true
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current)
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null
        indicatorRef.current?.setAttribute('data-ready', 'true')
      })
    }
  }, [activeSelector])

  useLayoutEffect(() => {
    measure()
  }, [measure, layoutKey])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      measure()
    })
    observer.observe(container)
    return () => {
      observer.disconnect()
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [measure])

  return { containerRef, indicatorRef, remeasure: measure }
}
