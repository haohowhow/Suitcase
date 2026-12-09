import { useCallback, useMemo, useRef, useState } from 'react'
import { commandErrorMessage, koofr } from '../../services/koofr'
import type { RemoteFile } from '../../types/backend'

interface FileClipboard {
  readonly mode: 'cut' | 'copy'
  readonly mountId: string
  readonly path: string
  readonly files: RemoteFile[]
}

interface FileOperationsOptions {
  mountId: string
  path: string
  ready: boolean
  operationBusy: boolean
  setOperationBusy: (busy: boolean) => void
  closeOperation: () => void
  refresh: () => Promise<void>
  refreshCurrent: () => Promise<void>
  showNotice: (message: string) => void
}

export function useFileOperations({
  mountId,
  path,
  ready,
  operationBusy,
  setOperationBusy,
  closeOperation,
  refresh,
  refreshCurrent,
  showNotice,
}: FileOperationsOptions) {
  const [fileClipboard, setFileClipboard] = useState<FileClipboard | null>(null)
  const [pasting, setPasting] = useState(false)
  const pasteInFlight = useRef(false)
  const clipboardGeneration = useRef(0)

  const clearClipboard = useCallback(() => {
    clipboardGeneration.current += 1
    setFileClipboard(null)
  }, [])

  const relocateFiles = useCallback(async (
    files: RemoteFile[], sourceMountId: string, destinationMountId: string, destinationPath: string, mode: 'move' | 'copy',
  ) => {
    const operation = mode === 'move' ? koofr.moveEntry : koofr.copyEntry
    const results = await Promise.allSettled(files.map((file) =>
      operation(sourceMountId, file.path, destinationMountId, destinationPath),
    ))
    const failed = files.filter((_, index) => results[index].status === 'rejected')
    const firstError = results.find((result) => result.status === 'rejected')
    const count = files.length - failed.length
    const success = mode === 'move' ? `已移动 ${count} 个项目` : `已复制 ${count} 个项目`
    const failure = mode === 'move' ? '无法移动项目。' : '无法复制项目。'
    const error = firstError ? commandErrorMessage(firstError.reason, failure) : ''
    showNotice(count > 0 ? [success, error].filter(Boolean).join(' · ') : error)
    return failed
  }, [showNotice])

  const stageClipboard = useCallback((files: RemoteFile[], mode: FileClipboard['mode']) => {
    if (!mountId || !files.length) return
    setFileClipboard({ mode, mountId, path, files })
    showNotice(mode === 'cut' ? `已剪切 ${files.length} 个项目` : `已复制 ${files.length} 个项目到剪贴板`)
  }, [showNotice, mountId, path])

  const canPaste = !!fileClipboard && !!mountId && ready
    && !pasting && !operationBusy
    && (fileClipboard.mountId !== mountId || fileClipboard.path !== path)
  const pasteClipboard = useCallback(async () => {
    if (!fileClipboard || !canPaste || pasteInFlight.current) return
    const generation = clipboardGeneration.current
    pasteInFlight.current = true
    setPasting(true)
    try {
      const failed = await relocateFiles(
        fileClipboard.files, fileClipboard.mountId, mountId, path,
        fileClipboard.mode === 'cut' ? 'move' : 'copy',
      )
      if (fileClipboard.mode === 'cut') {
        setFileClipboard((current) => current !== fileClipboard ? current
          : failed.length ? { ...current, files: failed } : null)
      }
      if (clipboardGeneration.current === generation) await refreshCurrent()
    } finally {
      pasteInFlight.current = false
      setPasting(false)
    }
  }, [canPaste, fileClipboard, relocateFiles, mountId, path, refreshCurrent])

  const clipboard = useMemo(() => ({
    canPaste,
    cutPaths: new Set(fileClipboard?.mode === 'cut' && fileClipboard.mountId === mountId
      ? fileClipboard.files.map((file) => file.path) : []),
    stage: stageClipboard,
    paste: () => void pasteClipboard(),
  }), [canPaste, fileClipboard, pasteClipboard, stageClipboard, mountId])

  const createFolder = async (modalInput: string) => {
    const name = modalInput.trim()
    if (!mountId || !name) return
    setOperationBusy(true)
    try {
      await koofr.createFolder(mountId, path, name)
      closeOperation()
      await refresh()
      showNotice(`已创建文件夹“${name}”`)
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法创建文件夹。'))
    } finally {
      setOperationBusy(false)
    }
  }

  const renameFile = async (file: RemoteFile | undefined, modalInput: string) => {
    const name = modalInput.trim()
    if (!file || !mountId || !name || name === file.name) return
    setOperationBusy(true)
    try {
      await koofr.renameEntry(mountId, file.path, name)
      closeOperation()
      await refresh()
      showNotice(`已重命名为“${name}”`)
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法重命名这个项目。'))
    } finally {
      setOperationBusy(false)
    }
  }

  const deleteFiles = async (pendingFiles: RemoteFile[]) => {
    if (!mountId || pendingFiles.length === 0) return
    setOperationBusy(true)
    try {
      const results = await Promise.allSettled(
        pendingFiles.map((file) => koofr.deleteEntry(mountId, file.path)),
      )
      const deletedCount = results.filter((result) => result.status === 'fulfilled').length
      const failed = results.filter((result) => result.status === 'rejected')
      closeOperation()
      if (failed.length === 0) {
        showNotice(`已删除 ${deletedCount} 个项目`)
      } else {
        const prefix = deletedCount > 0 ? `已删除 ${deletedCount} 个项目；` : ''
        showNotice(`${prefix}${commandErrorMessage(failed[0]?.reason, '其余项目删除失败。')}`)
      }
    } finally {
      await refresh()
      setOperationBusy(false)
    }
  }

  const executeRelocation = async (pendingFiles: RemoteFile[], destinationMountId: string, destinationPath: string, mode: 'move' | 'copy') => {
    if (!mountId || pendingFiles.length === 0) return
    setOperationBusy(true)
    try {
      await relocateFiles(pendingFiles, mountId, destinationMountId, destinationPath, mode)
      closeOperation()
    } finally {
      await refreshCurrent()
      setOperationBusy(false)
    }
  }

  return { clipboard, clearClipboard, createFolder, renameFile, deleteFiles, executeRelocation }
}
