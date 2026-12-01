import { useEffect, useState, type RefObject } from 'react'
import { isTauriRuntime, koofr } from '../../services/koofr'
import type { RemoteFile, SplitPackageInfo } from '../../types/backend'
import { isDirectory } from '../../utils/format'

const EMPTY_PACKAGES: ReadonlyMap<string, SplitPackageInfo> = new Map()
const EMPTY_HINTS: ReadonlyMap<string, string> = new Map()
const PROBE_BATCH_SIZE = 64
const PROBE_ROOT_MARGIN = '240px 0px'

export function splitPackageNameHint(name: string) {
  return /^(.+)\.parts(?:-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})?$/i.exec(name)?.[1]
}

export function useSplitPackages(mountId: string, files: RemoteFile[], enabled: boolean, listRef: RefObject<HTMLElement | null>) {
  const [results, setResults] = useState<{
    mountId: string
    files: RemoteFile[]
    packages: ReadonlyMap<string, SplitPackageInfo>
    hints: ReadonlyMap<string, string>
    checked: ReadonlySet<string>
    stopped: boolean
  }>()

  useEffect(() => {
    if (!enabled || !mountId || !isTauriRuntime()) return
    const directories = new Map(files.filter(isDirectory).map((file) => [file.path, file]))
    if (!directories.size) return
    const controller = new AbortController()
    const { signal } = controller
    const packages = new Map<string, SplitPackageInfo>()
    const hints = new Map<string, string>()
    const pending = new Map<string, RemoteFile>()
    const checked = new Set<string>()
    const attempted = new Set<string>()
    let frame: number | undefined
    let observer: IntersectionObserver | undefined
    let scanning = false
    let stopped = false

    const publishNextFrame = () => {
      if (frame !== undefined || signal.aborted) return
      frame = window.requestAnimationFrame(() => {
        frame = undefined
        setResults({
          mountId, files, packages: new Map(packages), hints: new Map(hints),
          checked: new Set(checked), stopped,
        })
      })
    }

    function probeNext() {
      if (scanning || stopped || signal.aborted || !pending.size) return
      const batch = [...pending.values()].sort((left, right) =>
        Number(Boolean(splitPackageNameHint(right.name))) - Number(Boolean(splitPackageNameHint(left.name))),
      ).slice(0, PROBE_BATCH_SIZE)
      const candidates = batch.map(({ path, modified }) => {
        attempted.add(path)
        pending.delete(path)
        return { path, modified }
      })
      scanning = true
      void koofr.scanSplitPackages(mountId, candidates, signal, (update) => {
        if (signal.aborted) return
        if (update.kind === 'hint' && !checked.has(update.path)) hints.set(update.path, update.name)
        else hints.delete(update.path)
        if (update.kind === 'confirmed') packages.set(update.path, update.package)
        publishNextFrame()
      }).catch(() => {
        stopped = true
        pending.clear()
        observer?.disconnect()
      }).finally(() => {
        if (signal.aborted) return
        for (const { path } of candidates) {
          hints.delete(path)
          checked.add(path)
        }
        scanning = false
        if (!observer && !pending.size) stopped = true
        publishNextFrame()
        probeNext()
      })
    }

    const list = listRef.current
    if (list && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        for (const { target, isIntersecting } of entries) {
          const path = (target as HTMLElement).dataset.selectionPath
          const file = path && directories.get(path)
          if (!file || attempted.has(file.path)) continue
          if (isIntersecting) pending.set(file.path, file)
          else pending.delete(file.path)
        }
        probeNext()
      }, { root: list, rootMargin: PROBE_ROOT_MARGIN })
      list.querySelectorAll<HTMLElement>('[data-selection-path]').forEach((row) => {
        if (row.dataset.selectionPath && directories.has(row.dataset.selectionPath)) observer?.observe(row)
      })
    } else {
      const fallback = [...directories.values()].sort((left, right) =>
        Number(Boolean(splitPackageNameHint(right.name))) - Number(Boolean(splitPackageNameHint(left.name))),
      ).slice(0, PROBE_BATCH_SIZE)
      for (const directory of fallback) pending.set(directory.path, directory)
      probeNext()
    }

    return () => {
      controller.abort()
      observer?.disconnect()
      if (frame !== undefined) window.cancelAnimationFrame(frame)
    }
  }, [enabled, files, listRef, mountId])

  const current = enabled && results?.mountId === mountId && results.files === files ? results : undefined
  return {
    packages: current?.packages ?? EMPTY_PACKAGES,
    hints: current?.hints ?? EMPTY_HINTS,
    isChecking: (path: string) => enabled && !current?.stopped && !current?.checked.has(path),
  }
}
