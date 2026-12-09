import { useEffect, type RefObject } from 'react'

const SPOTLIGHT_SELECTOR = [
  '.place-card--workspace',
  '.vault-card',
  '.sync-card',
  '.share-link-card',
  '.ft-mount-card',
  '.ft-group-card',
  '.skin-card',
  '.auth-form',
  '.storage--button',
].join(', ')

/**
 * Delegated pointer-tracking ceramic highlight for interactive cards.
 * Writes `--spot-x` / `--spot-y` directly on the hovered card node in a rAF tick
 * to preserve 120Hz responsiveness with zero React re-renders.
 */
export function usePointerSpotlight(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  useEffect(() => {
    const root = rootRef.current
    if (!root) return

    const clearAll = () => {
      for (const el of root.querySelectorAll<HTMLElement>('[data-spot="on"]')) {
        el.removeAttribute('data-spot')
      }
    }

    if (!enabled) {
      clearAll()
      return
    }

    let activeCard: HTMLElement | null = null
    let pendingX = 0
    let pendingY = 0
    let pendingCard: HTMLElement | null = null
    let rafId: number | null = null

    const clearCard = (card: HTMLElement | null) => {
      if (card) card.removeAttribute('data-spot')
    }

    const flush = () => {
      rafId = null
      if (!pendingCard || !pendingCard.isConnected) {
        clearCard(activeCard)
        activeCard = null
        return
      }
      if (activeCard && activeCard !== pendingCard) {
        clearCard(activeCard)
      }
      activeCard = pendingCard
      const rect = pendingCard.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      pendingCard.style.setProperty('--spot-x', `${(pendingX - rect.left).toFixed(1)}px`)
      pendingCard.style.setProperty('--spot-y', `${(pendingY - rect.top).toFixed(1)}px`)
      pendingCard.setAttribute('data-spot', 'on')
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      const target = event.target
      const card = target instanceof Element ? target.closest<HTMLElement>(SPOTLIGHT_SELECTOR) : null
      if (!card) {
        if (activeCard) {
          clearCard(activeCard)
          activeCard = null
        }
        pendingCard = null
        return
      }
      pendingCard = card
      pendingX = event.clientX
      pendingY = event.clientY
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flush)
      }
    }

    const onPointerLeave = () => {
      pendingCard = null
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
        rafId = null
      }
      clearCard(activeCard)
      activeCard = null
    }

    root.addEventListener('pointermove', onPointerMove, { passive: true })
    root.addEventListener('pointerleave', onPointerLeave)
    return () => {
      root.removeEventListener('pointermove', onPointerMove)
      root.removeEventListener('pointerleave', onPointerLeave)
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      clearAll()
    }
  }, [enabled, rootRef])
}
