import { isDirectory } from '../../utils/format'
import { koofr } from '../../services/koofr'
import type {
  DownloadConflictStrategy,
  RemoteFile,
  TransferResult,
} from '../../types/backend'

interface StartedDownload {
  readonly transferId: string
  readonly result: Promise<TransferResult>
  readonly localKind: 'file' | 'folder'
  readonly localPath: string
}

export async function beginDownload(
  file: RemoteFile,
  mountId: string,
  downloadDirectory: string,
  conflictStrategy?: DownloadConflictStrategy,
  transferId?: string,
): Promise<StartedDownload> {
  if (isDirectory(file)) {
    const selection = await koofr.prepareDownloadFolder(
      file.name,
      downloadDirectory,
      conflictStrategy,
    )
    return {
      ...koofr.downloadFolder(mountId, file.path, selection.grantId, transferId),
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
