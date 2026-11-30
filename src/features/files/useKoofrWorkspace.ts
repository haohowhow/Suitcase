import { useCallback, useEffect, useRef, useState } from 'react'
import { commandErrorMessage, koofr } from '../../services/koofr'
import type { KoofrMount, RemoteFile } from '../../types/backend'

type WorkspaceStatus = 'idle' | 'loading' | 'ready' | 'error'

interface WorkspaceState {
  mounts: KoofrMount[]
  activeMountId: string
  path: string
  files: RemoteFile[]
  status: WorkspaceStatus
  error: string
  lastSyncedAt: Date | null
}

interface Location {
  mountId: string
  path: string
}

function sameLocation(left: Location | undefined, right: Location) {
  return left?.mountId === right.mountId && left.path === right.path
}

const initialState: WorkspaceState = {
  mounts: [],
  activeMountId: '',
  path: '/',
  files: [],
  status: 'idle',
  error: '',
  lastSyncedAt: null,
}

function chooseInitialMount(mounts: KoofrMount[]) {
  return mounts.find((mount) => mount.isPrimary && mount.online)
    ?? mounts.find((mount) => mount.online)
    ?? mounts.find((mount) => mount.isPrimary)
    ?? mounts[0]
}

export function useKoofrWorkspace(enabled: boolean) {
  const [state, setState] = useState<WorkspaceState>(initialState)
  const requestSequence = useRef(0)
  const history = useRef<{ locations: Location[]; index: number }>({ locations: [], index: -1 })
  const [navigation, setNavigation] = useState({ canGoBack: false, canGoForward: false })

  const updateHistory = useCallback((locations: Location[], index: number) => {
    history.current = { locations, index }
    setNavigation({ canGoBack: index > 0, canGoForward: index < locations.length - 1 })
  }, [])

  const rememberLocation = useCallback((location: Location) => {
    const { locations, index } = history.current
    if (sameLocation(locations[index], location)) return
    const next = [...locations.slice(Math.max(0, index - 98), index + 1), location]
    updateHistory(next, next.length - 1)
  }, [updateHistory])

  const initialize = useCallback(async (forceRefresh = false) => {
    const requestId = ++requestSequence.current
    setState((current) => ({ ...current, status: 'loading', error: '' }))

    try {
      const mounts = await koofr.listMounts(forceRefresh)
      if (requestId !== requestSequence.current) return
      const activeMount = chooseInitialMount(mounts)
      if (!activeMount) {
        if (requestId === requestSequence.current) {
          setState({ ...initialState, status: 'error', error: '账户中没有可访问的存储位置。' })
        }
        return
      }

      const files = await koofr.listFiles(activeMount.id, '/', forceRefresh)
      if (requestId !== requestSequence.current) return
      rememberLocation({ mountId: activeMount.id, path: '/' })
      setState({
        mounts,
        activeMountId: activeMount.id,
        path: '/',
        files,
        status: 'ready',
        error: '',
        lastSyncedAt: new Date(),
      })
    } catch (error) {
      if (requestId !== requestSequence.current) return
      setState((current) => ({
        ...current,
        status: 'error',
        error: commandErrorMessage(error, '无法读取 Koofr 文件，请稍后重试。'),
      }))
    }
  }, [rememberLocation])

  const readDirectory = useCallback(async (mountId: string, path: string, forceRefresh = false) => {
    const requestId = ++requestSequence.current
    setState((current) => {
      const sameLocation = current.activeMountId === mountId && current.path === path
      return {
        ...current,
        activeMountId: mountId,
        path,
        files: sameLocation ? current.files : [],
        status: 'loading',
        error: '',
      }
    })

    try {
      const files = await koofr.listFiles(mountId, path, forceRefresh)
      if (requestId !== requestSequence.current) return
      setState((current) => ({
        ...current,
        activeMountId: mountId,
        path,
        files,
        status: 'ready',
        error: '',
        lastSyncedAt: new Date(),
      }))
    } catch (error) {
      if (requestId !== requestSequence.current) return
      setState((current) => ({
        ...current,
        status: 'error',
        error: commandErrorMessage(error, '无法读取这个文件夹，请稍后重试。'),
      }))
    }
  }, [])

  const loadDirectory = useCallback((mountId: string, path: string, forceRefresh = false) => {
    rememberLocation({ mountId, path })
    return readDirectory(mountId, path, forceRefresh)
  }, [readDirectory, rememberLocation])

  const goInHistory = useCallback((direction: -1 | 1) => {
    const { locations, index } = history.current
    const target = locations[index + direction]
    if (!target) return
    updateHistory(locations, index + direction)
    void readDirectory(target.mountId, target.path)
  }, [readDirectory, updateHistory])

  const refresh = useCallback(() => {
    if (!state.activeMountId) return Promise.resolve()
    return loadDirectory(state.activeMountId, state.path, true)
  }, [loadDirectory, state.activeMountId, state.path])

  const refreshCurrent = useCallback(() => {
    const { locations, index } = history.current
    const current = locations[index]
    return current ? readDirectory(current.mountId, current.path, true) : Promise.resolve()
  }, [readDirectory])

  const refreshIfAt = useCallback((mountId: string, path: string) => {
    const { locations, index } = history.current
    if (!sameLocation(locations[index], { mountId, path })) return Promise.resolve()
    return readDirectory(mountId, path, true)
  }, [readDirectory])

  useEffect(() => {
    if (enabled) {
      void initialize()
    } else {
      requestSequence.current += 1
      setState(initialState)
      updateHistory([], -1)
    }
  }, [enabled, initialize, updateHistory])

  return {
    ...state,
    ...navigation,
    goInHistory,
    initialize,
    loadDirectory,
    refresh,
    refreshCurrent,
    refreshIfAt,
  }
}
