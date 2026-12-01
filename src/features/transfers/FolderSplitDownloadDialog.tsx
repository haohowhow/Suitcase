import { Modal } from '../../components/Modal'
import type { FolderSplitChoice, FolderSplitOffer } from '../../types/backend'

interface FolderSplitDownloadDialogProps {
  readonly offer: FolderSplitOffer & { readonly folderName: string }
  readonly busy: boolean
  readonly onReply: (requestId: string, choice: FolderSplitChoice) => void
}

export function FolderSplitDownloadDialog({ offer, busy, onReply }: FolderSplitDownloadDialogProps) {
  const reply = (choice: FolderSplitChoice) => {
    if (!busy) onReply(offer.requestId, choice)
  }

  return (
    <Modal
      title="文件夹中发现分卷包"
      actionLabel="下载并还原为原文件"
      actionDisabled={busy}
      onAction={() => reply('restore')}
      secondaryActionLabel="按分卷包下载"
      secondaryActionDisabled={busy}
      onSecondaryAction={() => reply('keep')}
      onClose={() => reply('cancel')}
    >
      <p><strong translate="no">{offer.folderName}</strong></p>
      <p>{`${offer.packageCount} 个分卷包可还原为原文件。`}</p>
      <p>还原后，原文件会保存到分卷包所在的上一级目录。</p>
    </Modal>
  )
}
