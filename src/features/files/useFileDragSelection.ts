import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import type { RemoteFile } from '../../types/backend'

const DRAG_THRESHOLD = 5
const SCROLL_EDGE = 32

export function useFileDragSelection(
  scope: string,
  files: readonly RemoteFile[],
  selectedIds: ReadonlySet<string>,
  enabled: boolean,
  onCommit: (ids: Set<string>) => void,
) {
  const frameRef = useRef<HTMLDivElement>(null)
  const cancelDrag = useRef<(() => void) | null>(null)
  const suppressClick = useRef(false)
  const [preview, setPreview] = useState<ReadonlySet<string> | null>(null)

  useEffect(() => () => cancelDrag.current?.(), [scope, files, enabled])

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (cancelDrag.current) return
    suppressClick.current = false
    const { button, pointerType, pointerId, clientX, clientY, target } = event
    const list = event.currentTarget
    const frame = frameRef.current
    if (!enabled || !files.length || !frame || button !== 0 || pointerType !== 'mouse'
      || !(target instanceof Element) || target.closest('.file-row--header, .file-row--parent')) return
    const control = target.closest('button, a, input, select, [contenteditable="true"]')
    // File names fill their column. The space after the icon and text can start a drag.
    if (control && (control !== target || !control.classList.contains('file-name--button'))) return

    const viewport = list.getBoundingClientRect()
    const left = viewport.left + list.clientLeft
    const top = viewport.top + list.clientTop
    if (clientX < left || clientX >= left + list.clientWidth
      || clientY < top || clientY >= top + list.clientHeight) return

    const startX = clientX - left + list.scrollLeft
    const startY = clientY - top + list.scrollTop
    const toggle = event.ctrlKey || event.metaKey
    const keepSelection = toggle || event.shiftKey
    let x = clientX
    let y = clientY
    let animation = 0
    let lastSelection: Set<string> | null = null
    const captureRows = () => Array.from(list.querySelectorAll<HTMLElement>('[data-selection-path]'), (row) => {
      const rect = row.getBoundingClientRect()
      return {
        id: row.dataset.selectionPath!,
        left: rect.left - left + list.scrollLeft,
        right: rect.right - left + list.scrollLeft,
        top: rect.top - top + list.scrollTop,
        bottom: rect.bottom - top + list.scrollTop,
      }
    })
    let rows: ReturnType<typeof captureRows> | null = null

    const updateSelection = () => {
      const endX = list.scrollLeft + Math.max(0, Math.min(x - left, list.clientWidth))
      const endY = list.scrollTop + Math.max(0, Math.min(y - top, list.clientHeight))
      const x1 = Math.min(startX, endX)
      const x2 = Math.max(startX, endX)
      const y1 = Math.min(startY, endY)
      const y2 = Math.max(startY, endY)
      frame.style.left = `${x1}px`
      frame.style.top = `${y1}px`
      frame.style.width = `${x2 - x1}px`
      frame.style.height = `${y2 - y1}px`
      const next = new Set(keepSelection ? selectedIds : [])
      for (const row of rows ?? []) {
        if (row.right < x1 || row.left > x2 || row.bottom < y1 || row.top > y2) continue
        if (toggle && selectedIds.has(row.id)) next.delete(row.id)
        else next.add(row.id)
      }
      if (!lastSelection || next.size !== lastSelection.size || [...next].some((id) => !lastSelection?.has(id))) {
        lastSelection = next
        setPreview(next)
      }
      return next
    }

    const requestUpdate = () => {
      if (!rows || animation) return
      animation = window.requestAnimationFrame(() => {
        animation = 0
        const edge = Math.min(SCROLL_EDGE, list.clientHeight / 3)
        const offset = y - top
        const amount = Math.max(-edge, Math.min(0, offset - edge))
          + Math.min(edge, Math.max(0, offset - (list.clientHeight - edge)))
        const previousScroll = list.scrollTop
        list.scrollTop = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, previousScroll + amount / 2))
        updateSelection()
        if (list.scrollTop !== previousScroll) requestUpdate()
      })
    }

    const stop = () => {
      cancelDrag.current = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', cancelPointer)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', stop)
      window.removeEventListener('resize', stop)
      list.removeEventListener('scroll', requestUpdate)
      list.removeEventListener('lostpointercapture', cancelPointer)
      if (animation) window.cancelAnimationFrame(animation)
      if (list.hasPointerCapture?.(pointerId)) list.releasePointerCapture(pointerId)
      if (rows) {
        suppressClick.current = true
        frame.hidden = true
        setPreview(null)
      }
    }

    const move = (pointer: globalThis.PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      x = pointer.clientX
      y = pointer.clientY
      if (!rows) {
        if (Math.hypot(x - clientX, y - clientY) < DRAG_THRESHOLD) return
        rows = captureRows()
        list.setPointerCapture?.(pointerId)
        frame.hidden = false
        updateSelection()
      }
      pointer.preventDefault()
      requestUpdate()
    }

    const finish = (pointer: globalThis.PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      if (rows) {
        x = pointer.clientX
        y = pointer.clientY
        onCommit(updateSelection())
      }
      stop()
    }

    const cancelPointer = (pointer: globalThis.PointerEvent) => {
      if (pointer.pointerId === pointerId) stop()
    }

    const escape = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return
      if (rows) {
        key.preventDefault()
        key.stopPropagation()
      }
      stop()
    }

    cancelDrag.current = stop
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', cancelPointer)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', stop)
    window.addEventListener('resize', stop)
    list.addEventListener('scroll', requestUpdate)
    list.addEventListener('lostpointercapture', cancelPointer)
  }

  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (!suppressClick.current || event.detail === 0) return
    suppressClick.current = false
    event.preventDefault()
    event.stopPropagation()
  }

  return { frameRef, preview, onPointerDown, onClickCapture }
}
