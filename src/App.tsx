import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppSidebar, type NavView } from './components/AppSidebar'
import { Modal } from './components/Modal'
import { KeyboardShortcutsModal } from './components/KeyboardShortcuts'
import { ThemePicker } from './components/ThemePicker'
import { TitleBar } from './components/TitleBar'
import { WorkspaceTabs, type WorkspaceTabItem } from './components/WorkspaceTabs'
import { LoginPage } from './features/auth/LoginPage'
import { CollectionWorkspace } from './features/files/CollectionWorkspace'
import { CloudSearchDialog } from './features/files/CloudSearchDialog'
import { FileWorkspace } from './features/files/FileWorkspace'
import { CreateShareLinkDialog } from './features/links/CreateShareLinkDialog'
import { MoveDestinationDialog } from './features/files/MoveDestinationDialog'
import { useKoofrCollections, type CollectionView } from './features/files/useKoofrCollections'
import { useKoofrWorkspace } from './features/files/useKoofrWorkspace'
import { DownloadDestinationDialog } from './features/transfers/DownloadDestinationDialog'
import { FolderSplitDownloadDialog } from './features/transfers/FolderSplitDownloadDialog'
import { SplitUploadDialog } from './features/transfers/SplitUploadDialog'
import { TransferPanel } from './features/transfers/TransferPanel'
import { shouldPromptForFloatingWindow } from './features/transfers/floatingTransfer'
import { isDirectory } from './utils/format'
import {
  commandErrorMessage,
  isTauriRuntime,
  koofr,
} from './services/koofr'
import { readStoredTheme, storeTheme, type ThemeId } from './theme'
import { useAppSettings } from './hooks/useAppSettings'
import { useFileToolsManager } from './hooks/useFileToolsManager'
import { useFavoriteFolders } from './hooks/useFavoriteFolders'
import { useTransferManager } from './hooks/useTransferManager'
import { useSyncManager } from './hooks/useSyncManager'
import { useLatestRef } from './hooks/useLatestRef'
import { installRuntimeTranslations } from './i18n'
import {
  hasOpenDialog,
  isEditableTarget,
  isPrimaryMod,
  isRefreshShortcut,
  isShortcutsGuideToggle,
} from './shortcuts'
import type {
  LocatedFile,
  LocalFileSelection,
  RemoteFile,
  TrashItem,
  FilePreviewInfo,
  VaultEntry,
} from './types/backend'
import type { FileToolId } from './types/fileTools'
import type { DownloadTarget, SplitUploadSettings, UploadMode } from './types/files'

const FilePreviewModal = lazy(() =>
  import('./features/files/FilePreviewModal').then((m) => ({ default: m.FilePreviewModal })),
)
const SettingsPanel = lazy(() =>
  import('./features/settings/SettingsPanel').then((m) => ({ default: m.SettingsPanel })),
)
const SyncWorkspace = lazy(() =>
  import('./features/sync/SyncWorkspace').then((m) => ({ default: m.SyncWorkspace })),
)
const VaultWorkspace = lazy(() =>
  import('./features/vault/VaultWorkspace').then((m) => ({ default: m.VaultWorkspace })),
)
const ShareLinksWorkspace = lazy(() =>
  import('./features/links/ShareLinksWorkspace').then((m) => ({ default: m.ShareLinksWorkspace })),
)
const ConnectedPlacesWorkspace = lazy(() =>
  import('./features/places/ConnectedPlacesWorkspace').then((m) => ({ default: m.ConnectedPlacesWorkspace })),
)

const FileToolsWorkspace = lazy(() =>
  import('./features/file-tools/FileToolsWorkspace').then((m) => ({ default: m.FileToolsWorkspace })),
)

type ShareTab = 'items' | 'links'
type ModalKind = 'settings' | 'shortcuts' | 'theme' | 'download' | 'splitUpload' | 'splitPrompt' | 'uploadDrop' | 'floatingPrompt' | 'share' | 'createFolder' | 'rename' | 'move' | 'copy' | 'delete' | 'emptyTrash' | null
type AuthState = 'checking' | 'signedOut' | 'signingIn' | 'signedIn'

const SHARE_TABS: readonly WorkspaceTabItem<ShareTab>[] = [
  { id: 'items', label: '共享项目' },
  { id: 'links', label: '分享链接' },
]

interface PendingDownload {
  readonly files: DownloadTarget[]
  readonly mountId: string
  readonly directory: string
}

interface PendingSplitUpload {
  readonly selection: LocalFileSelection
  readonly mountId: string
  readonly path: string
}

interface PendingDrop {
  readonly selections: LocalFileSelection[]
  readonly mountId: string
  readonly path: string
}

interface FileClipboard {
  readonly mode: 'cut' | 'copy'
  readonly mountId: string
  readonly path: string
  readonly files: RemoteFile[]
}

interface FilePreviewState {
  readonly fileName: string
  readonly previewInfo: FilePreviewInfo
  readonly onDownload: () => void
}

function App() {
  const [activeView, setActiveView] = useState<NavView>('files')
  const [shareTab, setShareTab] = useState<ShareTab>('items')
  const [authState, setAuthState] = useState<AuthState>('checking')
  const [loginError, setLoginError] = useState('')
  const [savedEmail, setSavedEmail] = useState('')
  const [modalKind, setModalKind] = useState<ModalKind>(null)
  const [modalInput, setModalInput] = useState('')
  const [pendingFiles, setPendingFiles] = useState<RemoteFile[]>([])
  const [operationBusy, setOperationBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [themeId, setThemeId] = useState<ThemeId>(readStoredTheme)

  const noticeTimeoutRef = useRef<number | null>(null)
  const toastRef = useRef<HTMLDivElement>(null)
  const showNotice = useCallback((message: string) => {
    setNotice(message)
    if (noticeTimeoutRef.current !== null) {
      window.clearTimeout(noticeTimeoutRef.current)
    }
    noticeTimeoutRef.current = window.setTimeout(() => {
      setNotice('')
      noticeTimeoutRef.current = null
    }, 3200)
  }, [])

  useEffect(() => {
    const element = toastRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null
    if (!element) return
    if (notice) {
      try {
        element.showPopover?.()
      } catch {
        // Popover API may already be open or unsupported in tests.
      }
    } else {
      try {
        element.hidePopover?.()
      } catch {
        // Ignore when already hidden.
      }
    }
  }, [notice])

  const onEmailCleared = useCallback(() => setSavedEmail(''), [])
  const {
    settings,
    setSettings,
    settingsLoading,
    settingsBusy,
    settingsError,
    setSettingsError,
    downloadSettingsError,
    versionInfo,
    openSettings,
    updateCacheSettings,
    updateFileScanConcurrency,
    updateLoggingSettings,
    updateTransferSettings,
    browseWorkDirectory,
    updateWorkDirectory,
    updateDownloadSettings,
    browseSettingsDownloadDirectory,
    clearMetadataCache,
    clearLogs,
    forgetSavedLogin,
    updateAppearance,
    updateGeneral,
    updateAdvancedTransfer,
    updateDownloadBehavior,
    updateBandwidth,
    updateNotifications,
    answerFloatingWindowPrompt,
    updateLinkDefaults,
    updateSecurity,
    updateHistoryPolicy,
  } = useAppSettings(showNotice, onEmailCleared)

  const [pendingDownload, setPendingDownload] = useState<PendingDownload | null>(null)
  const [pendingSplitUpload, setPendingSplitUpload] = useState<PendingSplitUpload | null>(null)
  const [pendingDrop, setPendingDrop] = useState<PendingDrop | null>(null)
  const [filePreview, setFilePreview] = useState<FilePreviewState | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [fileClipboard, setFileClipboard] = useState<FileClipboard | null>(null)
  const [pasting, setPasting] = useState(false)
  const pasteInFlight = useRef(false)
  const collectionView: CollectionView | null =
    activeView === 'recent'
      ? '最近的文件'
      : activeView === 'shared' && shareTab === 'items'
        ? '已共享'
        : activeView === 'trash'
          ? '回收站'
          : null

  const workspace = useKoofrWorkspace(authState === 'signedIn')
  const favoriteFolders = useFavoriteFolders(authState === 'signedIn', showNotice)
  const collections = useKoofrCollections(authState === 'signedIn', collectionView ?? '')
  const activeMount = workspace.mounts.find((mount) => mount.id === workspace.activeMountId)
  const openSearch = useCallback(() => setSearchOpen(true), [])

  const sync = useSyncManager(authState, showNotice)
  const activeViewRef = useRef(activeView)
  const fileToolsViewRef = useRef<FileToolId>('usage')
  useEffect(() => {
    activeViewRef.current = activeView
  }, [activeView])
  const notifyFileToolsScanComplete = useCallback(() => {
    if (activeViewRef.current !== 'fileTools' || fileToolsViewRef.current === 'rename') {
      showNotice('文件工具扫描已完成')
    }
  }, [showNotice])
  const fileTools = useFileToolsManager({
    authState,
    onRemoteChange: workspace.refreshCurrent,
    onBackgroundScanComplete: notifyFileToolsScanComplete,
  })
  useEffect(() => {
    fileToolsViewRef.current = fileTools.view
  }, [fileTools.view])

  const fileToolsBadges = useMemo(() => (
    fileTools.results
      ? {
          empty: fileTools.results.emptyFolders.length,
          duplicates: fileTools.results.duplicates.length + fileTools.results.candidates.length,
        }
      : undefined
  ), [fileTools.results])

  const openDownloadDestination = useCallback((
    files: DownloadTarget[],
    mountId: string,
    directory: string,
    error = '',
  ) => {
    setPendingDownload({ files, mountId, directory })
    if (error) showNotice(error)
    setModalKind('download')
  }, [showNotice])

  const {
    transfers,
    setTransfers,
    transferVisible,
    setTransferVisible,
    downloadBusy,
    folderSplitOffer,
    replyingToFolderSplit,
    replyFolderSplitOffer,
    setDownloadBusy,
    downloadError,
    setDownloadError,
    startDownloads,
    handleDownload,
    browseDownloadDirectory,
    cancelTransfer,
    pauseTransfer,
    resumeTransfer,
    discardResumableTransfer,
    clearFinishedTransfers,
    openDownloadedFile,
    openDownloadedFolder,
    startVaultTransfer,
    startSelectedUpload,
    startUploadBatch,
    holdBatchAdmission,
  } = useTransferManager(
    authState,
    settings,
    themeId,
    workspace.refreshCurrent,
    workspace.refreshIfAt,
    showNotice,
    openDownloadDestination,
    sync,
  )

  const confirmDownload = useCallback(async (targetDirectory: string, askEveryTime: boolean) => {
    if (!pendingDownload) return
    setDownloadBusy(true)
    setDownloadError('')
    try {
      if (!askEveryTime || settings?.askDownloadLocation !== askEveryTime) {
        setSettings(await koofr.updateDownloadSettings(targetDirectory, askEveryTime))
      }
      await startDownloads(pendingDownload.files, pendingDownload.mountId, targetDirectory)
      setModalKind(null)
      setPendingDownload(null)
    } catch (error) {
      setDownloadError(commandErrorMessage(error, '无法使用这个下载位置，请检查路径后重试。'))
    } finally {
      setDownloadBusy(false)
    }
  }, [pendingDownload, setDownloadBusy, setDownloadError, setSettings, settings?.askDownloadLocation, startDownloads])
  const activeTransferCount = transfers.filter((item) =>
    item.state === 'queued' || item.state === 'running' || item.state === 'retrying').length
  const syncActiveCount = useMemo(
    () => sync.pairs.filter((pair) =>
      pair.status === 'syncing' || pair.status === 'scanning' || pair.status === 'initializing').length,
    [sync.pairs],
  )
  const syncIssueCount = useMemo(
    () => sync.pairs.reduce((sum, pair) => sum + pair.issueCount, 0),
    [sync.pairs],
  )
  // Read by the idle-logout timer without restarting it on every progress event.
  const activeTransferCountRef = useRef(0)

  useEffect(() => {
    activeTransferCountRef.current = activeTransferCount
  }, [activeTransferCount])

  useEffect(() => {
    const root = document.querySelector<HTMLElement>('.app-shell')
    if (!root) return
    return installRuntimeTranslations(root, settings?.language ?? 'system')
  }, [settings?.language, authState, modalKind])

  useEffect(() => {
    let active = true

    if (!isTauriRuntime()) {
      setAuthState('signedOut')
      return () => { active = false }
    }

    void koofr.getSettings()
      .then((loadedSettings) => {
        if (active) setSettings(loadedSettings)
      })
      .catch((error) => {
        if (active) {
          setSettingsError(commandErrorMessage(error, '无法加载应用设置。'))
        }
      })

    koofr.restoreSavedLogin()
      .then((bootstrap) => {
        if (!active) return
        setSavedEmail(bootstrap.savedEmail ?? '')
        setAuthState(bootstrap.session.authenticated ? 'signedIn' : 'signedOut')
      })
      .catch(async (error) => {
        if (active) {
          setLoginError(commandErrorMessage(error, '无法恢复保存的登录信息，请手动登录。'))
          try {
            const localSettings = await koofr.getSettings()
            if (active) setSavedEmail(localSettings.savedEmail ?? '')
          } catch {
            // The login form remains usable even if optional local settings cannot be read.
          }
          setAuthState('signedOut')
        }
      })

    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void koofr.onFloatingWindowDisabled(() => {
      setSettings((current) => current
        ? {
            ...current,
            floatingWindowEnabled: false,
            floatingWindowPrompted: true,
          }
        : current)
    }).then((stopListening) => {
      if (disposed) stopListening()
      else unlisten = stopListening
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [setSettings])

  // Set once the floating window prompt was answered in this session, even if
  // saving the answer failed, so the prompt is not reopened right away.
  const floatingPromptAnsweredRef = useRef(false)

  useEffect(() => {
    if (shouldPromptForFloatingWindow(
      authState === 'signedIn',
      settings !== null,
      (settings?.floatingWindowPrompted ?? false) || floatingPromptAnsweredRef.current,
      modalKind !== null,
    )) {
      setModalKind('floatingPrompt')
    }
  }, [authState, modalKind, settings])

  const respondToFloatingPrompt = useCallback(
    async (enabled: boolean) => {
      floatingPromptAnsweredRef.current = true
      await answerFloatingWindowPrompt(enabled)
      // Close whatever the outcome: a failure is reported as a notice, and keeping
      // the dialog open would leave the whole window unusable.
      setModalKind((current) => (current === 'floatingPrompt' ? null : current))
    },
    [answerFloatingWindowPrompt],
  )

  useEffect(() => {
    if (authState !== 'signedIn') return
    if (!settings?.confirmQuitWithTransfers) return
    const hasActive = transfers.some(
      (item) =>
        item.state === 'queued' || item.state === 'running' || item.state === 'retrying',
    )
    if (!hasActive) return
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [authState, settings?.confirmQuitWithTransfers, transfers])

  useEffect(() => {
    if (authState !== 'signedIn') return
    const minutes = settings?.idleAutoLogoutMinutes ?? 0
    if (!minutes) return
    const timeout = minutes * 60 * 1000
    let lastActive = Date.now()
    const markActive = () => {
      lastActive = Date.now()
    }
    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'wheel',
    ]
    events.forEach((event) => window.addEventListener(event, markActive, { passive: true }))
    const interval = window.setInterval(() => {
      // A running transfer counts as activity: signing out would interrupt it,
      // so the idle countdown only starts once the queue is empty.
      if (activeTransferCountRef.current > 0) {
        lastActive = Date.now()
        return
      }
      if (Date.now() - lastActive >= timeout && authState === 'signedIn') {
        void logout()
      }
    }, Math.max(30_000, Math.min(timeout / 2, 5 * 60_000)))
    return () => {
      window.clearInterval(interval)
      events.forEach((event) => window.removeEventListener(event, markActive))
    }
  }, [authState, settings?.idleAutoLogoutMinutes])

  const selectTheme = (nextTheme: ThemeId) => {
    setThemeId(nextTheme)
    storeTheme(nextTheme)
  }

  const login = async (email: string, appPassword: string, rememberPassword: boolean) => {
    if (!isTauriRuntime()) {
      setLoginError('登录功能需要在 Suitcase 桌面应用中使用。')
      return
    }

    setLoginError('')
    setAuthState('signingIn')
    try {
      const session = await koofr.connect(email, appPassword, rememberPassword)
      if (!session.authenticated) {
        setLoginError('Koofr 未能建立登录会话，请重试。')
        setAuthState('signedOut')
        return
      }
      setSavedEmail(rememberPassword ? email : '')
      setAuthState('signedIn')
    } catch (error) {
      setLoginError(commandErrorMessage(error, '登录失败，请稍后重试。'))
      setAuthState('signedOut')
    }
  }

  const logout = useCallback(async () => {
    holdBatchAdmission(true)
    try {
      await koofr.disconnect()
      setModalKind(null)
      setFilePreview(null)
      setPendingDrop(null)
      setPendingSplitUpload(null)
      setPendingDownload(null)
      setSearchOpen(false)
      setFileClipboard(null)
      setActiveView('files')
      setShareTab('items')
      setLoginError('')
      setTransfers([])
      setAuthState('signedOut')
    } catch (error) {
      holdBatchAdmission(false)
      showNotice(commandErrorMessage(error, '暂时无法退出登录，请重试。'))
    }
  }, [holdBatchAdmission, setTransfers, showNotice])





  const dropTarget = useLatestRef({
    mountId: workspace.activeMountId,
    path: workspace.path,
    acceptsDrop: authState === 'signedIn' && activeView === 'files'
      && workspace.status === 'ready' && modalKind === null && filePreview === null,
  })

  useEffect(() => {
    if (authState !== 'signedIn' || !isTauriRuntime()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void koofr.onUploadDrop((result) => {
      if (disposed) return
      const target = dropTarget.current
      if (!target.acceptsDrop || document.querySelector('dialog[open]')) {
        if ('Ok' in result) void koofr.discardUploadSelection(result.Ok).catch(() => {})
        return
      }
      if ('Err' in result) {
        showNotice(commandErrorMessage(result.Err, '无法读取拖入的项目。'))
        return
      }
      if (!result.Ok.length) return
      target.acceptsDrop = false
      setPendingDrop({ selections: result.Ok, mountId: target.mountId, path: target.path })
      setModalKind('uploadDrop')
    }).then((stop) => {
      if (disposed) stop()
      else unlisten = stop
    }).catch(() => {})
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [authState, dropTarget, showNotice])

  const handleUpload = useCallback(async (mode: UploadMode) => {
    if (!workspace.activeMountId) return
    const uploadMountId = workspace.activeMountId
    const uploadPath = workspace.path
    try {
      const selections = mode === 'split'
        ? [await koofr.selectUploadFile()].filter((item) => item !== null)
        : await koofr.selectUploadItems(mode === 'folder')
      if (selections.length === 0) return
      const selection = selections[0]
      if (mode === 'split') {
        setPendingSplitUpload({ selection, mountId: uploadMountId, path: uploadPath })
        setModalKind('splitUpload')
        return
      }
      const thresholdBytes = (settings?.autoSplitThresholdMib ?? 512) * 1024 * 1024
      if (selections.length === 1 && selection.fileSize !== null && selection.fileSize > thresholdBytes) {
        setPendingSplitUpload({ selection, mountId: uploadMountId, path: uploadPath })
        setModalKind('splitPrompt')
        return
      }
      startUploadBatch(selections, uploadMountId, uploadPath)
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法选择本地文件。'))
    }
  }, [settings?.autoSplitThresholdMib, showNotice, startUploadBatch, workspace.activeMountId, workspace.path])

  const dismissSplitUpload = useCallback(() => {
    if (pendingSplitUpload) void koofr.discardUploadSelection([pendingSplitUpload.selection]).catch(() => {})
    setPendingSplitUpload(null)
    setModalKind(null)
  }, [pendingSplitUpload])

  const confirmSplitUpload = useCallback((splitSettings: SplitUploadSettings) => {
    if (!pendingSplitUpload) return
    const pending = pendingSplitUpload
    setPendingSplitUpload(null)
    setModalKind(null)
    void startSelectedUpload(pending.selection, pending.mountId, pending.path, splitSettings)
  }, [pendingSplitUpload, startSelectedUpload])

  const uploadPendingAsSingleFile = useCallback(() => {
    if (!pendingSplitUpload) return
    const pending = pendingSplitUpload
    setPendingSplitUpload(null)
    setModalKind(null)
    void startSelectedUpload(pending.selection, pending.mountId, pending.path, null)
  }, [pendingSplitUpload, startSelectedUpload])

  const openHelp = useCallback(() => {
    void koofr.openExternalPage('issues').catch((error) => {
      showNotice(commandErrorMessage(error, '无法打开帮助页面。'))
    })
  }, [showNotice])



  const openFilePreview = useCallback(async (
    file: RemoteFile,
    mountId: string,
    onDownload: () => void,
  ) => {
    if (!mountId) return
    try {
      const previewInfo = await koofr.prepareFilePreview(mountId, file.path)
      setFilePreview({ fileName: file.name, previewInfo, onDownload })
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法预览此文件，请下载后打开。'))
    }
  }, [showNotice])

  const openVaultFilePreview = useCallback(async (
    repoId: string,
    entry: VaultEntry,
    onDownload: () => void,
  ) => {
    try {
      const previewInfo = await koofr.prepareVaultPreview(repoId, entry.id)
      setFilePreview({ fileName: entry.name, previewInfo, onDownload })
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法预览此加密文件，请下载后打开。'))
    }
  }, [showNotice])

  // Stable while a preview is open, so unrelated app re-renders do not hand the
  // modal new callbacks.
  const closeFilePreview = useCallback(() => {
    if (filePreview) {
      koofr.closeFilePreview(filePreview.previewInfo.sessionId).catch(() => {})
    }
    setFilePreview(null)
  }, [filePreview])

  const downloadPreviewedFile = useCallback(() => {
    if (!filePreview) return
    const download = filePreview.onDownload
    closeFilePreview()
    download()
  }, [closeFilePreview, filePreview])

  const openCreateFolder = useCallback(() => {
    setModalInput('')
    setPendingFiles([])
    setModalKind('createFolder')
  }, [])

  const createFolder = async () => {
    const name = modalInput.trim()
    if (!workspace.activeMountId || !name) return
    setOperationBusy(true)
    try {
      await koofr.createFolder(workspace.activeMountId, workspace.path, name)
      setModalKind(null)
      await workspace.refresh()
      showNotice(`已创建文件夹“${name}”`)
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法创建文件夹。'))
    } finally {
      setOperationBusy(false)
    }
  }

  const openRename = useCallback((file: RemoteFile) => {
    setModalInput(file.name)
    setPendingFiles([file])
    setModalKind('rename')
  }, [])

  const openShare = useCallback((file: RemoteFile) => {
    setPendingFiles([file])
    setModalKind('share')
  }, [])

  const renameFile = async () => {
    const file = pendingFiles[0]
    const name = modalInput.trim()
    if (!file || !workspace.activeMountId || !name || name === file.name) return
    setOperationBusy(true)
    try {
      await koofr.renameEntry(workspace.activeMountId, file.path, name)
      setModalKind(null)
      await workspace.refresh()
      showNotice(`已重命名为“${name}”`)
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法重命名这个项目。'))
    } finally {
      setOperationBusy(false)
    }
  }

  const openDelete = useCallback((files: RemoteFile[]) => {
    setPendingFiles(files)
    setModalKind('delete')
  }, [])

  const deleteFiles = async () => {
    if (!workspace.activeMountId || pendingFiles.length === 0) return
    setOperationBusy(true)
    try {
      const results = await Promise.allSettled(
        pendingFiles.map((file) => koofr.deleteEntry(workspace.activeMountId, file.path)),
      )
      const deletedCount = results.filter((result) => result.status === 'fulfilled').length
      const failed = results.filter((result) => result.status === 'rejected')
      setModalKind(null)
      if (failed.length === 0) {
        showNotice(`已删除 ${deletedCount} 个项目`)
      } else {
        const prefix = deletedCount > 0 ? `已删除 ${deletedCount} 个项目；` : ''
        showNotice(`${prefix}${commandErrorMessage(failed[0]?.reason, '其余项目删除失败。')}`)
      }
    } finally {
      await workspace.refresh()
      setOperationBusy(false)
    }
  }

  const openMove = useCallback((files: RemoteFile[]) => {
    setPendingFiles(files)
    setModalKind('move')
  }, [])

  const openCopy = useCallback((files: RemoteFile[]) => {
    setPendingFiles(files)
    setModalKind('copy')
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

  const executeRelocation = async (destinationMountId: string, destinationPath: string, mode: 'move' | 'copy') => {
    if (!workspace.activeMountId || pendingFiles.length === 0) return
    setOperationBusy(true)
    try {
      await relocateFiles(pendingFiles, workspace.activeMountId, destinationMountId, destinationPath, mode)
      setModalKind(null)
    } finally {
      await workspace.refreshCurrent()
      setOperationBusy(false)
    }
  }

  const stageClipboard = useCallback((files: RemoteFile[], mode: FileClipboard['mode']) => {
    if (!workspace.activeMountId || !files.length) return
    setFileClipboard({ mode, mountId: workspace.activeMountId, path: workspace.path, files })
    showNotice(mode === 'cut' ? `已剪切 ${files.length} 个项目` : `已复制 ${files.length} 个项目到剪贴板`)
  }, [showNotice, workspace.activeMountId, workspace.path])

  const canPaste = !!fileClipboard && !!workspace.activeMountId && workspace.status === 'ready'
    && !pasting && !operationBusy
    && (fileClipboard.mountId !== workspace.activeMountId || fileClipboard.path !== workspace.path)
  const pasteClipboard = useCallback(async () => {
    if (!fileClipboard || !canPaste || pasteInFlight.current) return
    pasteInFlight.current = true
    setPasting(true)
    try {
      const failed = await relocateFiles(
        fileClipboard.files, fileClipboard.mountId, workspace.activeMountId, workspace.path,
        fileClipboard.mode === 'cut' ? 'move' : 'copy',
      )
      if (fileClipboard.mode === 'cut') {
        setFileClipboard((current) => current !== fileClipboard ? current
          : failed.length ? { ...current, files: failed } : null)
      }
      await workspace.refreshCurrent()
    } finally {
      pasteInFlight.current = false
      setPasting(false)
    }
  }, [canPaste, fileClipboard, relocateFiles, workspace.activeMountId, workspace.path, workspace.refreshCurrent])

  const clipboard = useMemo(() => ({
    canPaste,
    cutPaths: new Set(fileClipboard?.mode === 'cut' && fileClipboard.mountId === workspace.activeMountId
      ? fileClipboard.files.map((file) => file.path) : []),
    stage: stageClipboard,
    paste: () => void pasteClipboard(),
  }), [canPaste, fileClipboard, pasteClipboard, stageClipboard, workspace.activeMountId])

  const openLocatedFile = useCallback((file: LocatedFile) => {
    const segments = file.path.split('/').filter(Boolean)
    const targetPath = isDirectory(file)
      ? file.path
      : segments.length <= 1 ? '/' : `/${segments.slice(0, -1).join('/')}`
    setActiveView('files')
    void workspace.loadDirectory(file.mountId, targetPath)
  }, [workspace.loadDirectory])

  const locateSearchResult = useCallback((file: LocatedFile) => {
    setSearchOpen(false)
    setActiveView('files')
    void workspace.loadDirectory(file.mountId, file.path.slice(0, file.path.lastIndexOf('/')) || '/')
  }, [workspace.loadDirectory])

  const openFileToolsLocation = useCallback((mountId: string, path: string, directory: boolean) => {
    const segments = path.split('/').filter(Boolean)
    const targetPath = directory
      ? (path || '/')
      : segments.length <= 1 ? '/' : `/${segments.slice(0, -1).join('/')}`
    setActiveView('files')
    void workspace.loadDirectory(mountId, targetPath)
  }, [workspace.loadDirectory])

  const openLinkLocation = useCallback((mountId: string, path: string) => {
    setActiveView('files')
    void workspace.loadDirectory(mountId, path)
  }, [workspace.loadDirectory])

  const restoreTrash = useCallback(async (items: TrashItem[]) => {
    if (items.length === 0) return
    setOperationBusy(true)
    try {
      await koofr.restoreTrash(items)
      await collections.load('回收站', true)
      showNotice(`已提交恢复 ${items.length} 个项目`)
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法恢复所选项目。'))
    } finally {
      setOperationBusy(false)
    }
  }, [collections.load, showNotice])

  const restoreAllTrash = useCallback(async () => {
    setOperationBusy(true)
    try {
      await koofr.restoreAllTrash()
      await collections.load('回收站', true)
      showNotice('已提交恢复全部项目')
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法恢复回收站项目。'))
    } finally {
      setOperationBusy(false)
    }
  }, [collections.load, showNotice])

  const openEmptyTrash = useCallback(() => {
    setModalInput('')
    setModalKind('emptyTrash')
  }, [])

  const emptyTrash = async () => {
    if (modalInput !== '永久删除') return
    setOperationBusy(true)
    try {
      await koofr.emptyTrash(modalInput)
      setModalKind(null)
      await collections.load('回收站', true)
      showNotice('回收站已永久清空')
    } catch (error) {
      showNotice(commandErrorMessage(error, '无法清空回收站。'))
    } finally {
      setOperationBusy(false)
    }
  }

  const selectNavigation = useCallback((view: NavView) => {
    setActiveView(view)
    if (view === 'files') {
      if (workspace.activeMountId) {
        void workspace.loadDirectory(workspace.activeMountId, workspace.path)
      }
      return
    }
  }, [workspace.activeMountId, workspace.loadDirectory, workspace.path])

  const selectFileTool = useCallback((tool: FileToolId) => {
    fileTools.setView(tool)
    setActiveView('fileTools')
  }, [fileTools.setView])

  const openFavoriteFolder = useCallback((mountId: string, path: string) => {
    setActiveView('files')
    void workspace.loadDirectory(mountId, path)
  }, [workspace.loadDirectory])

  const pinCurrentFolder = useCallback(async () => {
    if (!workspace.activeMountId) return
    const folderName = workspace.path === '/'
      ? activeMount?.name
      : workspace.path.split('/').filter(Boolean).at(-1)
    if (!folderName) return
    const pinned = favoriteFolders.folders.some((folder) =>
      folder.mountId === workspace.activeMountId && folder.path === workspace.path)
    if (pinned) {
      await favoriteFolders.remove(workspace.activeMountId, workspace.path)
    } else {
      await favoriteFolders.add(workspace.activeMountId, workspace.path, folderName)
    }
  }, [activeMount?.name, favoriteFolders, workspace.activeMountId, workspace.path])

  const pinSelectedFolder = useCallback(async (file: RemoteFile) => {
    if (!isDirectory(file)) return
    const pinned = favoriteFolders.folders.some((folder) =>
      folder.mountId === workspace.activeMountId && folder.path === file.path)
    if (pinned) {
      await favoriteFolders.remove(workspace.activeMountId, file.path)
    } else {
      await favoriteFolders.add(workspace.activeMountId, file.path, file.name)
    }
  }, [favoriteFolders, workspace.activeMountId])

  const openMountFromPlaces = useCallback((mountId: string) => {
    setActiveView('files')
    void workspace.loadDirectory(mountId, '/')
  }, [workspace.loadDirectory])

  const handleRefreshMounts = useCallback(
    () => void workspace.initialize(true),
    [workspace.initialize],
  )

  const handleOpenSettings = useCallback(() => {
    setModalKind('settings')
    void openSettings()
  }, [openSettings])
  const handleToggleTransfers = useCallback(
    () => setTransferVisible((visible) => !visible),
    [setTransferVisible],
  )
  const handleCloseTransfer = useCallback(() => setTransferVisible(false), [setTransferVisible])
  const handleOpenShortcuts = useCallback(() => setModalKind('shortcuts'), [])
  const globalShortcutState = useLatestRef({
    modalKind,
    transferVisible,
    openSearch,
    handleOpenSettings,
    handleToggleTransfers,
    handleCloseTransfer,
    selectNavigation,
  })
  useEffect(() => {
    if (authState !== 'signedIn') return
    const navigationShortcuts: readonly NavView[] = [
      'files', 'recent', 'shared', 'trash', 'sync', 'vault', 'places', 'fileTools',
    ]
    // Registered on `document`: workspace handlers and these global ones share
    // the bubble phase, and the window-level fallbacks below run after them.
    const documentKeyDown = (event: KeyboardEvent) => {
      const state = globalShortcutState.current
      if (isShortcutsGuideToggle(event)) {
        if (state.modalKind === 'shortcuts') {
          event.preventDefault()
          setModalKind(null)
        } else if (!hasOpenDialog()) {
          event.preventDefault()
          setModalKind('shortcuts')
        }
        return
      }
      if (isPrimaryMod(event) && !event.shiftKey && event.key === ',') {
        if (state.modalKind === 'settings') {
          event.preventDefault()
          setModalKind(null)
        } else if (!hasOpenDialog()) {
          event.preventDefault()
          state.handleOpenSettings()
        }
        return
      }
      if (hasOpenDialog() || !isPrimaryMod(event) || event.shiftKey) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        state.openSearch()
      } else if (key === 'j') {
        event.preventDefault()
        state.handleToggleTransfers()
      } else if (key >= '1' && key <= '8' && !isEditableTarget(event.target)) {
        event.preventDefault()
        state.selectNavigation(navigationShortcuts[Number(key) - 1])
      }
    }
    const windowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || hasOpenDialog()) return
      const state = globalShortcutState.current
      if (isPrimaryMod(event) && !event.shiftKey && event.key.toLowerCase() === 'f'
        && !isEditableTarget(event.target)) {
        event.preventDefault()
        state.openSearch()
      } else if (isRefreshShortcut(event)) {
        // Keep a view that has no refresh action from reloading the whole WebView.
        event.preventDefault()
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
        && event.key === 'Escape' && !isEditableTarget(event.target) && state.transferVisible) {
        event.preventDefault()
        state.handleCloseTransfer()
      }
    }
    document.addEventListener('keydown', documentKeyDown)
    window.addEventListener('keydown', windowKeyDown)
    return () => {
      document.removeEventListener('keydown', documentKeyDown)
      window.removeEventListener('keydown', windowKeyDown)
    }
  }, [authState, globalShortcutState])
  const handleMountChange = useCallback(
    (mountId: string) => void workspace.loadDirectory(mountId, '/'),
    [workspace.loadDirectory],
  )
  const handleNavigate = useCallback(
    (path: string) => void workspace.loadDirectory(workspace.activeMountId, path),
    [workspace.activeMountId, workspace.loadDirectory],
  )
  const handleWorkspaceRefresh = useCallback(
    () => void (workspace.activeMountId ? workspace.refresh() : workspace.initialize()),
    [workspace.activeMountId, workspace.initialize, workspace.refresh],
  )
  const handleWorkspaceUpload = useCallback(
    (mode: UploadMode) => void handleUpload(mode),
    [handleUpload],
  )
  const handleWorkspaceDownload = useCallback(
    (file: DownloadTarget | DownloadTarget[]) => void handleDownload(file, workspace.activeMountId),
    [handleDownload, workspace.activeMountId],
  )
  const handleWorkspacePreview = useCallback(
    (file: RemoteFile) => void openFilePreview(
      file,
      workspace.activeMountId,
      () => void handleDownload(file, workspace.activeMountId),
    ),
    [handleDownload, openFilePreview, workspace.activeMountId],
  )
  const handleCollectionRefresh = useCallback(
    () => void collections.refresh(),
    [collections.refresh],
  )
  const handleCollectionDownload = useCallback(
    (file: LocatedFile) => void handleDownload(file, file.mountId),
    [handleDownload],
  )
  const handleCollectionPreview = useCallback(
    (file: LocatedFile) => void openFilePreview(
      file,
      file.mountId,
      () => void handleDownload(file, file.mountId),
    ),
    [handleDownload, openFilePreview],
  )
  const handleRestoreTrash = useCallback(
    (items: TrashItem[]) => void restoreTrash(items),
    [restoreTrash],
  )
  const handleRestoreAllTrash = useCallback(
    () => void restoreAllTrash(),
    [restoreAllTrash],
  )
  const handleCancelTransfer = useCallback((id: string) => void cancelTransfer(id), [cancelTransfer])
  const handlePauseTransfer = useCallback((id: string) => void pauseTransfer(id), [pauseTransfer])
  const handleResumeTransfer = useCallback((id: string) => void resumeTransfer(id), [resumeTransfer])
  const handleDiscardTransfer = useCallback((id: string) => void discardResumableTransfer(id), [discardResumableTransfer])
  const handleOpenDownloadedFile = useCallback((id: string) => void openDownloadedFile(id), [openDownloadedFile])
  const handleOpenDownloadedFolder = useCallback((id: string) => void openDownloadedFolder(id), [openDownloadedFolder])
  const handleClearFinishedTransfers = useCallback(() => void clearFinishedTransfers(), [clearFinishedTransfers])

  return (
    <div
      className="app-shell"
      data-theme={themeId}
      data-density={settings?.density ?? 'standard'}
      data-reduce-motion={settings?.reduceMotion ? 'true' : 'false'}
    >
      <TitleBar />

      {authState === 'checking' ? (
        <main className="auth-loading" aria-live="polite">
          <span className="auth-spinner" />
          正在检查登录状态…
        </main>
      ) : null}

      {authState === 'signedOut' || authState === 'signingIn' ? (
        <LoginPage
          busy={authState === 'signingIn'}
          error={loginError}
          initialEmail={savedEmail}
          onLogin={login}
          onThemeClick={() => setModalKind('theme')}
        />
      ) : null}

      {authState === 'signedIn' ? (
        <div className="app-body">
          <AppSidebar
            activeView={activeView}
            onSelect={selectNavigation}
            activeFileTool={fileTools.view}
            onSelectFileTool={selectFileTool}
            fileToolsBadges={fileToolsBadges}
            favoriteFolders={favoriteFolders.folders}
            activeFavoriteLocation={{
              mountId: workspace.activeMountId,
              path: workspace.path,
            }}
            onOpenFavoriteFolder={openFavoriteFolder}
            onRemoveFavoriteFolder={(folder) => void favoriteFolders.remove(folder.mountId, folder.path)}
            transferVisible={transferVisible}
            activeTransferCount={activeTransferCount}
            onToggleTransfers={handleToggleTransfers}
            syncActiveCount={syncActiveCount}
            syncIssueCount={syncIssueCount}
            fileToolsActive={fileTools.work === 'scan' || fileTools.work === 'verify' || fileTools.batchRenameProgress !== null}
            mountCount={workspace.mounts.length}
            onSettingsClick={handleOpenSettings}
            onLogoutClick={logout}
            onHelpClick={openHelp}
            onShortcutsClick={handleOpenShortcuts}
            storageName={activeMount?.name ?? ''}
            storageUsed={activeMount?.spaceUsed ?? null}
            storageTotal={activeMount?.spaceTotal ?? null}
          />
          {activeView === 'sync' ? (
            <Suspense fallback={<main className="workspace" />}>
              <SyncWorkspace
                mounts={workspace.mounts}
                defaultMountId={workspace.activeMountId}
                defaultRemotePath={workspace.path}
                sync={sync}
              />
            </Suspense>
          ) : activeView === 'vault' ? (
            <Suspense fallback={<main className="workspace" />}>
              <VaultWorkspace
                mounts={workspace.mounts}
                defaultMountId={workspace.activeMountId}
                defaultParentPath={workspace.path}
                onNotice={showNotice}
                onTransferStarted={startVaultTransfer}
                onPreview={(repoId, entry, onDownload) => {
                  void openVaultFilePreview(repoId, entry, onDownload)
                }}
              />
            </Suspense>
          ) : activeView === 'places' ? (
            <Suspense fallback={<main className="workspace" />}>
              <ConnectedPlacesWorkspace
                mounts={workspace.mounts}
                activeMountId={workspace.activeMountId}
                loading={workspace.status === 'loading'}
                onOpenMount={openMountFromPlaces}
                onRefresh={handleRefreshMounts}
              />
            </Suspense>
          ) : activeView === 'fileTools' ? (
            <Suspense fallback={<main className="workspace" />}>
              <FileToolsWorkspace
                currentMountId={workspace.activeMountId}
                currentPath={workspace.path}
                onRemoteChange={workspace.refreshCurrent}
                controller={fileTools}
                workspaceMounts={workspace.mounts}
                onOpenLocation={openFileToolsLocation}
              />
            </Suspense>
          ) : activeView === 'shared' && shareTab === 'links' ? (
            <Suspense fallback={<main className="workspace" />}>
              <ShareLinksWorkspace
                mounts={workspace.mounts}
                onOpenLocation={openLinkLocation}
                onNotice={showNotice}
                headerTabs={
                  <WorkspaceTabs
                    ariaLabel="共享视图"
                    items={SHARE_TABS}
                    activeId={shareTab}
                    onChange={setShareTab}
                  />
                }
              />
            </Suspense>
          ) : collectionView !== null ? (
            <CollectionWorkspace
              view={collectionView}
              files={collections.files}
              trash={collections.trash}
              retentionDays={collections.retentionDays}
              loading={collections.status === 'loading'}
              error={collections.error}
              diagnostic={collections.diagnostic}
              lastSyncedAt={collections.lastSyncedAt}
              busy={operationBusy}
              headerTabs={activeView === 'shared' ? (
                <WorkspaceTabs
                  ariaLabel="共享视图"
                  items={SHARE_TABS}
                  activeId={shareTab}
                  onChange={setShareTab}
                />
              ) : undefined}
              onRefresh={handleCollectionRefresh}
              onOpenLocation={openLocatedFile}
              onDownload={handleCollectionDownload}
              onPreview={handleCollectionPreview}
              onRestore={handleRestoreTrash}
              onRestoreAll={handleRestoreAllTrash}
              onEmptyTrash={openEmptyTrash}
            />
          ) : (
            <FileWorkspace
              mounts={workspace.mounts}
              activeMountId={workspace.activeMountId}
              path={workspace.path}
              files={workspace.files}
              loading={workspace.status === 'loading'}
              error={workspace.error}
              lastSyncedAt={workspace.lastSyncedAt}
              onMountChange={handleMountChange}
              onNavigate={handleNavigate}
              onRefresh={handleWorkspaceRefresh}
              onCreateFolder={openCreateFolder}
              onUpload={handleWorkspaceUpload}
              onDownload={handleWorkspaceDownload}
              onPreview={handleWorkspacePreview}
              onShare={openShare}
              onRename={openRename}
              onMove={openMove}
              onCopy={openCopy}
              onDelete={openDelete}
              onSearch={openSearch}
              canGoBack={workspace.canGoBack}
              canGoForward={workspace.canGoForward}
              onHistory={workspace.goInHistory}
              isCurrentFolderPinned={favoriteFolders.folders.some((folder) =>
                folder.mountId === workspace.activeMountId && folder.path === workspace.path)}
              onTogglePinCurrentFolder={() => void pinCurrentFolder()}
              onTogglePinFolder={(file) => void pinSelectedFolder(file)}
              isFolderPinned={(file) => favoriteFolders.folders.some((folder) =>
                folder.mountId === workspace.activeMountId && folder.path === file.path)}
              clipboard={clipboard}
            />
          )}
          {transferVisible ? (
            <button
              className="transfer-panel-backdrop"
              type="button"
              aria-label="收起传输面板"
              onClick={handleCloseTransfer}
            />
          ) : null}
          <TransferPanel
            visible={transferVisible}
            items={transfers}
            mounts={workspace.mounts}
            onClose={handleCloseTransfer}
            onCancel={handleCancelTransfer}
            onPause={handlePauseTransfer}
            onResume={handleResumeTransfer}
            onDiscard={handleDiscardTransfer}
            onOpenFile={handleOpenDownloadedFile}
            onOpenFolder={handleOpenDownloadedFolder}
            onClearFinished={handleClearFinishedTransfers}
          />
        </div>
      ) : null}

      {notice ? <div ref={toastRef} className="toast" role="status" popover="manual">{notice}</div> : null}

      {authState === 'signedIn' && searchOpen ? (
        <CloudSearchDialog mounts={workspace.mounts} currentMountId={workspace.activeMountId} currentPath={workspace.path}
          onClose={() => setSearchOpen(false)} onLocate={locateSearchResult}
          onPreview={handleCollectionPreview} onDownload={handleCollectionDownload} />
      ) : null}

      {authState === 'signedIn' && modalKind === 'download' && pendingDownload ? (
        <DownloadDestinationDialog
          fileName={pendingDownload.files[0].splitRestore?.fileName ?? pendingDownload.files[0].name}
          itemCount={pendingDownload.files.length}
          conflictStrategy={settings?.downloadConflictStrategy}
          initialDirectory={pendingDownload.directory}
          initialAskEveryTime={settings?.askDownloadLocation ?? true}
          busy={downloadBusy}
          error={downloadError}
          onBrowse={browseDownloadDirectory}
          onClose={() => {
            setModalKind(null)
            setPendingDownload(null)
            setDownloadError('')
          }}
          onConfirm={(directory, askEveryTime) => void confirmDownload(directory, askEveryTime)}
        />
      ) : null}

      {authState === 'signedIn' && !modalKind && folderSplitOffer ? (
        <FolderSplitDownloadDialog
          key={folderSplitOffer.requestId}
          offer={folderSplitOffer}
          busy={replyingToFolderSplit}
          onReply={(requestId, choice) => void replyFolderSplitOffer(requestId, choice)}
        />
      ) : null}

      {authState === 'signedIn' && modalKind === 'uploadDrop' && pendingDrop ? (
        <Modal
          title="上传拖入的项目"
          actionLabel="开始上传"
          secondaryActionLabel="取消"
          onClose={() => {
            void koofr.discardUploadSelection(pendingDrop.selections).catch(() => {})
            setPendingDrop(null)
            setModalKind(null)
          }}
          onAction={() => {
            startUploadBatch(pendingDrop.selections, pendingDrop.mountId, pendingDrop.path)
            setPendingDrop(null)
            setModalKind(null)
          }}
        >
          <p>上传 {pendingDrop.selections.length} 个项目到 <strong translate="no">
            {workspace.mounts.find((mount) => mount.id === pendingDrop.mountId)?.name} {pendingDrop.path}
          </strong></p>
          <ul className="upload-drop__items">
            {pendingDrop.selections.map((selection) => <li key={selection.grantId} translate="no">{selection.fileName}</li>)}
          </ul>
        </Modal>
      ) : null}

      {authState === 'signedIn' && modalKind === 'splitPrompt' && pendingSplitUpload ? (
        <Modal
          title="这是一个大文件"
          actionLabel="使用分卷上传"
          secondaryActionLabel="直接上传"
          onSecondaryAction={uploadPendingAsSingleFile}
          onClose={dismissSplitUpload}
          onAction={() => setModalKind('splitUpload')}
        >
          <p>
            文件大于 {settings?.autoSplitThresholdMib ?? 512} MiB。建议使用分卷上传：网络中断后可以从断点继续，不必重新上传整个文件。
          </p>
          <p>直接上传会在 Koofr 中保存为单个文件，但中断后需要从头开始。</p>
        </Modal>
      ) : null}

      {authState === 'signedIn' && modalKind === 'splitUpload' && pendingSplitUpload ? (
        <SplitUploadDialog
          fileName={pendingSplitUpload.selection.fileName}
          defaultPartMiB={settings?.defaultSplitPartMib ?? 64}
          onClose={dismissSplitUpload}
          onConfirm={confirmSplitUpload}
        />
      ) : null}

      {authState === 'signedIn' && modalKind === 'createFolder' ? (
        <Modal
          title="新建文件夹"
          actionLabel={operationBusy ? '正在创建…' : '创建文件夹'}
          actionDisabled={operationBusy || !modalInput.trim()}
          onClose={() => setModalKind(null)}
          onAction={() => void createFolder()}
        >
          <label className="modal-field">
            <span>文件夹名称</span>
            <input
              autoFocus
              value={modalInput}
              maxLength={255}
              onChange={(event) => setModalInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !operationBusy && modalInput.trim()) {
                  event.preventDefault()
                  void createFolder()
                }
              }}
            />
          </label>
        </Modal>
      ) : null}

      {authState === 'signedIn' && modalKind === 'share' && pendingFiles[0] && workspace.activeMountId ? (
        <CreateShareLinkDialog
          mountId={workspace.activeMountId}
          file={pendingFiles[0]}
          defaultKind={settings?.linkDefaultKind ?? 'download'}
          expireDays={settings?.linkDefaultExpireDays ?? 0}
          requirePassword={settings?.linkDefaultRequirePassword ?? false}
          onClose={() => setModalKind(null)}
        />
      ) : null}

      {authState === 'signedIn' && modalKind === 'rename' ? (
        <Modal
          title="重命名"
          actionLabel={operationBusy ? '正在保存…' : '保存名称'}
          actionDisabled={operationBusy || !modalInput.trim() || modalInput.trim() === pendingFiles[0]?.name}
          onClose={() => setModalKind(null)}
          onAction={() => void renameFile()}
        >
          <label className="modal-field">
            <span>新名称</span>
            <input
              autoFocus
              value={modalInput}
              maxLength={255}
              onChange={(event) => setModalInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !operationBusy && modalInput.trim() && modalInput.trim() !== pendingFiles[0]?.name) {
                  event.preventDefault()
                  void renameFile()
                }
              }}
            />
          </label>
        </Modal>
      ) : null}

      {authState === 'signedIn' && modalKind === 'delete' ? (
        <Modal
          title="确认删除"
          actionLabel={operationBusy ? '正在删除…' : `删除 ${pendingFiles.length} 个项目`}
          actionDisabled={operationBusy}
          onClose={() => setModalKind(null)}
          onAction={() => void deleteFiles()}
        >
          <p>确定要删除所选的 {pendingFiles.length} 个项目吗？Koofr 存储中删除的项目会移入回收站，可在保留期内恢复。</p>
        </Modal>
      ) : null}

      {authState === 'signedIn' && (modalKind === 'move' || modalKind === 'copy') && pendingFiles.length > 0 && workspace.activeMountId ? (
        <MoveDestinationDialog
          files={pendingFiles}
          mountId={workspace.activeMountId}
          mounts={workspace.mounts}
          busy={operationBusy}
          mode={modalKind}
          onClose={() => setModalKind(null)}
          onConfirm={(mntId, path) => void executeRelocation(mntId, path, modalKind)}
        />
      ) : null}

      {authState === 'signedIn' && modalKind === 'emptyTrash' ? (
        <Modal
          title="永久清空回收站"
          actionLabel={operationBusy ? '正在永久删除…' : '永久清空'}
          actionDisabled={operationBusy || modalInput !== '永久删除'}
          onClose={() => setModalKind(null)}
          onAction={() => void emptyTrash()}
        >
          <p>回收站中的所有项目将被永久删除，且无法恢复。请输入“永久删除”以确认。</p>
          <label className="modal-field modal-field--spaced">
            <span>确认文字</span>
            <input
              autoFocus
              value={modalInput}
              onChange={(event) => setModalInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !operationBusy && modalInput === '永久删除') {
                  event.preventDefault()
                  void emptyTrash()
                }
              }}
            />
          </label>
        </Modal>
      ) : null}

      {authState === 'signedIn' && modalKind === 'floatingPrompt' ? (
        <Modal
          title="显示传输悬浮窗？"
          actionLabel={settingsBusy ? '正在开启…' : '开启悬浮窗'}
          actionDisabled={settingsBusy}
          secondaryActionLabel="暂不开启"
          secondaryActionDisabled={settingsBusy}
          onClose={() => {
            if (!settingsBusy) void respondToFloatingPrompt(false)
          }}
          onSecondaryAction={() => void respondToFloatingPrompt(false)}
          onAction={() => void respondToFloatingPrompt(true)}
        >
          <div className="floating-window-prompt">
            <p>开启后会在桌面置顶显示当前传输进度与状态，方便在后台传输时随时查看。</p>
            <p>悬浮窗可自由拖动位置，单击暂停或继续任务，双击返回主窗口。</p>
          </div>
        </Modal>
      ) : null}

      {authState === 'signedIn' && modalKind === 'settings' ? (
        <Modal title="设置" actionLabel="完成" className="modal--settings" onClose={() => setModalKind(null)}>
          <Suspense fallback={<div className="settings-loading"><span className="auth-spinner" />正在读取本地设置…</div>}>
            <SettingsPanel
              settings={settings}
              loading={settingsLoading}
              busy={settingsBusy}
              error={settingsError}
              downloadError={downloadSettingsError}
              onCacheModeChange={(cacheMode) => {
                if (settings) void updateCacheSettings(
                  cacheMode,
                  settings.cacheTtlMinutes,
                )
              }}
              onFileScanConcurrencyChange={updateFileScanConcurrency}
              onCacheTtlChange={(cacheTtlMinutes) => {
                if (settings) void updateCacheSettings(
                  settings.cacheMode,
                  cacheTtlMinutes,
                )
              }}
              onLoggingSettingsChange={(next) => void updateLoggingSettings(
                next.logLevel,
                next.logRetentionDays,
                next.logMaxFileSizeMb,
              )}
              onTransferSettingsChange={(next) => void updateTransferSettings(
                next.autoRetryNetworkErrors,
                next.networkRetryLimit,
                next.networkRetryIntervalSeconds,
              )}
              onDownloadSettingsChange={(directory, askDownloadLocation) => {
                void updateDownloadSettings(directory, askDownloadLocation)
              }}
              onBrowseDownloadDirectory={browseSettingsDownloadDirectory}
              onBrowseWorkDirectory={browseWorkDirectory}
              onWorkDirectoryChange={(directory, moveExisting) => {
                void updateWorkDirectory(directory, moveExisting)
              }}
              onClearCache={() => void clearMetadataCache()}
              onClearLogs={() => void clearLogs()}
              onForgetLogin={() => void forgetSavedLogin()}
              themeId={themeId}
              onThemeChange={selectTheme}
              onAppearanceChange={updateAppearance}
              onGeneralChange={updateGeneral}
              onTransferAdvancedChange={updateAdvancedTransfer}
              onDownloadBehaviorChange={updateDownloadBehavior}
              onBandwidthChange={updateBandwidth}
              onNotificationChange={updateNotifications}
              onLinkDefaultsChange={updateLinkDefaults}
              onSecurityChange={updateSecurity}
              onHistoryPolicyChange={updateHistoryPolicy}
              onClearDownloadHistory={() => void clearFinishedTransfers()}
              versionInfo={versionInfo}
              onOpenExternalPage={(page) => {
                void koofr.openExternalPage(page).catch((error) => {
                  setSettingsError(commandErrorMessage(error, '无法打开外部页面。'))
                })
              }}
            />
          </Suspense>
        </Modal>
      ) : null}

      {authState === 'signedIn' && modalKind === 'shortcuts' ? (
        <KeyboardShortcutsModal onClose={() => setModalKind(null)} />
      ) : null}
      {modalKind === 'theme' ? (
        <Modal title="外观主题" actionLabel="完成" onClose={() => setModalKind(null)}>
          <ThemePicker value={themeId} onChange={selectTheme} />
        </Modal>
      ) : null}

      {filePreview ? (
        <Suspense fallback={null}>
          <FilePreviewModal
            previewInfo={filePreview.previewInfo}
            fileName={filePreview.fileName}
            onClose={closeFilePreview}
            onDownload={downloadPreviewedFile}
          />
        </Suspense>
      ) : null}
    </div>
  )
}

export default App
