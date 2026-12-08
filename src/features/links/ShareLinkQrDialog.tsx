import { Copy, Download, Upload } from 'lucide-react'
import { useState } from 'react'
import { Modal } from '../../components/Modal'
import type { PublicLink } from '../../types/backend'
import { ShareLinkQrCode } from './ShareLinkQrCode'
import { isLinkExpired, linkDisplayLabel, linkShareUrl } from './linkUtils'

interface ShareLinkQrDialogProps {
  readonly link: PublicLink
  readonly onClose: () => void
}

export function ShareLinkQrDialog({ link, onClose }: ShareLinkQrDialogProps) {
  const [copiedField, setCopiedField] = useState<'url' | 'password' | null>(null)
  const [copyError, setCopyError] = useState('')
  const label = linkDisplayLabel(link)
  const url = linkShareUrl(link)
  const expired = isLinkExpired(link)

  const copyValue = async (value: string, field: 'url' | 'password') => {
    setCopyError('')
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(field)
    } catch {
      setCopyError('无法自动复制，请选中内容后手动复制。')
    }
  }

  return (
    <Modal title="分享二维码" actionLabel="关闭" onClose={onClose}>
      <div className="share-qr-dialog">
        <div className="create-share-target">
          <span aria-hidden="true">{link.kind === 'upload' ? <Upload /> : <Download />}</span>
          <span>
            <strong translate="no">{label}</strong>
            <small translate="no">{link.path}</small>
          </span>
        </div>

        <div className="share-qr-frame">
          <ShareLinkQrCode value={url} label={`${label} 的分享二维码`} />
        </div>

        <p className="share-qr-guide">
          {link.kind === 'upload'
            ? '用手机扫码即可直接向此文件夹上传文件。'
            : '用手机扫码即可直接打开并下载。'}
        </p>

        {expired ? (
          <p className="share-qr-notice share-qr-notice--expired" role="alert">
            此链接已过期，扫码前请先延长有效期。
          </p>
        ) : null}

        {link.hasPassword ? (
          <p className="share-qr-notice">
            此链接受密码保护，扫码打开后需输入分享密码。
          </p>
        ) : null}

        <div className="share-qr-field">
          <input
            aria-label="分享链接地址"
            value={url}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
          />
          <button
            className="secondary-button"
            type="button"
            onClick={() => void copyValue(url, 'url')}
          >
            <Copy aria-hidden="true" />
            {copiedField === 'url' ? '已复制' : '复制链接'}
          </button>
        </div>

        {link.generatedPassword ? (
          <div className="share-qr-field">
            <input
              aria-label="分享密码"
              value={link.generatedPassword}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              className="secondary-button"
              type="button"
              onClick={() => void copyValue(link.generatedPassword!, 'password')}
            >
              <Copy aria-hidden="true" />
              {copiedField === 'password' ? '已复制密码' : '复制密码'}
            </button>
          </div>
        ) : null}

        {copyError ? <p className="settings-error" role="alert">{copyError}</p> : null}
      </div>
    </Modal>
  )
}
