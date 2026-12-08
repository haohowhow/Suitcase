import { useCallback, useEffect, useRef, useState } from 'react'
import { commandErrorMessage, koofr } from '../services/koofr'
import type { FavoriteFolder } from '../types/backend'

interface FavoriteFoldersState {
  readonly folders: readonly FavoriteFolder[]
  readonly loading: boolean
  readonly error: string
}

const EMPTY_STATE: FavoriteFoldersState = { folders: [], loading: false, error: '' }

export function useFavoriteFolders(enabled: boolean, onError: (message: string) => void) {
  const [state, setState] = useState<FavoriteFoldersState>(EMPTY_STATE)
  const [reloadKey, setReloadKey] = useState(0)
  const generation = useRef(0)
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  useEffect(() => {
    const current = ++generation.current
    if (!enabled) {
      setState(EMPTY_STATE)
      return () => { generation.current += 1 }
    }
    setState((previous) => ({ ...previous, loading: true, error: '' }))
    void koofr.listFavoriteFolders()
      .then((folders) => {
        if (current === generation.current) setState({ folders, loading: false, error: '' })
      })
      .catch((error: unknown) => {
        if (current !== generation.current) return
        const message = commandErrorMessage(error, '无法读取收藏夹，请稍后重试。')
        setState({ folders: [], loading: false, error: message })
        onErrorRef.current(message)
      })
    return () => { generation.current += 1 }
  }, [enabled, reloadKey])

  const add = useCallback(async (mountId: string, path: string, name: string) => {
    const current = generation.current
    try {
      const folders = await koofr.addFavoriteFolder(mountId, path, name)
      if (current === generation.current) setState({ folders, loading: false, error: '' })
      return true
    } catch (error) {
      if (current === generation.current) {
        onErrorRef.current(commandErrorMessage(error, '无法固定这个文件夹，请稍后重试。'))
      }
      return false
    }
  }, [])

  const remove = useCallback(async (mountId: string, path: string) => {
    const current = generation.current
    try {
      const folders = await koofr.removeFavoriteFolder(mountId, path)
      if (current === generation.current) setState({ folders, loading: false, error: '' })
      return true
    } catch (error) {
      if (current === generation.current) {
        onErrorRef.current(commandErrorMessage(error, '无法取消固定，请稍后重试。'))
      }
      return false
    }
  }, [])

  return { ...state, add, remove, reload: useCallback(() => setReloadKey((key) => key + 1), []) }
}
