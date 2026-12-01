import { isDirectory } from '../../utils/format'
import { koofr } from '../../services/koofr'
import type {
  DownloadConflictStrategy,
  FolderSplitOffer,
  TransferResult,
} from '../../types/backend'
import type { DownloadTarget } from '../../types/files'

interface StartedDownload {
  readonly transferId: string
  readonly result: Promise<TransferResult>
  readonly localKind: 'file' | 'folder'
  readonly localPath: string
}

export async function beginDownload(
  file: DownloadTarget,
  mountId: string,
  downloadDirectory: string,
  conflictStrategy: DownloadConflictStrategy | undefined,
  transferId: string,
  onSplitOffer: (offer: FolderSplitOffer) => void,
): Promise<StartedDownload> {
  if (file.splitRestore) {
    const selection = await koofr.prepareSplitDownload(
      mountId,
      file.path,
      file.splitRestore.manifestSha256,
      downloadDirectory,
      conflictStrategy,
    )
    return {
      ...koofr.downloadSplitPackage(selection.grantId, transferId),
      localKind: 'file',
      localPath: selection.localPath ?? selection.fileName,
    }
  }
  if (isDirectory(file)) {
    const selection = await koofr.prepareDownloadFolder(
      file.name,
      downloadDirectory,
      conflictStrategy,
    )
    return {
      ...koofr.downloadFolder(mountId, file.path, selection.grantId, transferId, onSplitOffer),
      localKind: 'folder',
      localPath: selection.localPath ?? selection.fileName,
    }
  }

  const selection = await koofr.prepareDownloadLocation(
    file.name,
    downloadDirectory,
    conflictStrategy,
  )
  return {
    ...koofr.downloadFile(mountId, file.path, selection.grantId, transferId),
    localKind: 'file',
    localPath: selection.localPath ?? selection.fileName,
  }
}
