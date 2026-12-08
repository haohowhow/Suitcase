import { Copy, FileText, Folder, LoaderCircle, QrCode, Share2 } from 'lucide-react'
import { useState } from 'react'
import { Modal } from '../../components/Modal'
import { commandErrorMessage } from '../../services/koofr'
import { publicLinks } from '../../services/publicLinks'
import type { PublicLink, PublicLinkKind, RemoteFile } from '../../types/backend'
import { isDirectory } from '../../utils/format'
import { ShareLinkQrCode } from './ShareLinkQrCode'
import { formatLinkExpiration, linkDisplayLabel, linkShareUrl } from './linkUtils'

interface CreateShareLinkDialogProps {
  readonly mountId: string
  readonly file: RemoteFile
  readonly onClose: () => void
  readonly defaultKind?: PublicLinkKind
  readonly expireDays?: number
  readonly requirePassword?: boolean
}

export function CreateShareLinkDialog({
  mountId,
  file,
  onClose,
  defaultKind = 'download',
  expireDays = 0,
  requirePassword = false,
}: CreateShareLinkDialogProps) {
  const directory = isDirectory(file)
  const [kind, setKind] = useState<PublicLinkKind>(directory ? defaultKind : 'download')
  const [selectedExpireDays, setSelectedExpireDays] = useState(expireDays)
  const [selectedRequirePassword, setSelectedRequirePassword] = useState(requirePassword)
  const [created, setCreated] = useState<PublicLink | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [showQr, setShowQr] = useState(false)

  const createLink = async () => {
    setBusy(true)
    setError('')
    try {
      setCreated(await publicLinks.create(mountId, file.path, {
        kind: directory ? kind : 'download',
        expireDays: selectedExpireDays,
        requirePassword: selectedRequirePassword,
      }))
    } catch (createError) {
      setError(commandErrorMessage(createError, '无法为所选项目创建分享链接。'))
    } finally {
      setBusy(false)
    }
  }

  const copyLink = async () => {
    if (!created) return
    try {
      await navigator.clipboard.writeText(created.shortUrl || created.url)
      setCopied(true)
    } catch {
      setError('无法自动复制，请选中地址后手动复制。')
    }
  }

  return (
    <Modal
      title="分享所选项目"
      actionLabel={created ? '完成' : busy ? '正在创建…' : '创建链接'}
      actionDisabled={busy}
      onClose={onClose}
      onAction={created ? onClose : () => void createLink()}
    >
      <div className="create-share-dialog">
        <div className="create-share-target">
          <span aria-hidden="true">{directory ? <Folder /> : <FileText />}</span>
          <span>
            <strong translate="no">{file.name}</strong>
            <small translate="no">{file.path}</small>
          </span>
        </div>

        {!created ? (
          <>
            <label className="create-share-kind">
              分享方式
              {directory ? (
                <select value={kind} onChange={(event) => setKind(event.target.value as PublicLinkKind)} disabled={busy}>
                  <option value="download">发送下载链接</option>
                  <option value="upload">接收文件链接</option>
                </select>
              ) : (
                <span><Share2 aria-hidden="true" />发送下载链接</span>
              )}
            </label>
            <label className="create-share-kind">
              链接有效期
              <select
                aria-label="链接有效期"
                value={selectedExpireDays}
                onChange={(event) => setSelectedExpireDays(Number(event.target.value))}
                disabled={busy}
              >
                <option value={0}>永不过期</option>
                <option value={1}>1 天</option>
                <option value={7}>7 天</option>
                <option value={30}>30 天</option>
                <option value={90}>90 天</option>
                <option value={365}>365 天</option>
              </select>
            </label>
            <div className="download-dialog__preference">
              <span>
                <strong>设置密码</strong>
                <small>创建后自动生成一次性分享密码</small>
              </span>
              <button
                className={`settings-switch${selectedRequirePassword ? ' settings-switch--on' : ''}`}
                type="button"
                role="switch"
                aria-checked={selectedRequirePassword}
                aria-label="设置密码"
                disabled={busy}
                onClick={() => setSelectedRequirePassword((current) => !current)}
              >
                <span aria-hidden="true" />
              </button>
            </div>
          </>
        ) : (
          <div className="create-share-result" role="status">
            <strong>链接已创建</strong>
            <small>{created.kind === 'upload' ? '其他人可以向此文件夹上传文件。' : '其他人可以通过此链接下载所选项目。'}</small>
            {created.validTo ? (
              <small className="create-share-result__meta">{formatLinkExpiration(created).label}</small>
            ) : null}
            <input aria-label="分享链接地址" value={linkShareUrl(created)} readOnly onFocus={(event) => event.currentTarget.select()} />
            {created.generatedPassword ? (
              <input
                aria-label="一次性生成的分享密码"
                value={created.generatedPassword}
                readOnly
                onFocus={(event) => event.currentTarget.select()}
              />
            ) : null}
            <div className="create-share-result__actions">
              <button className="secondary-button" type="button" onClick={() => void copyLink()}>
                <Copy aria-hidden="true" />{copied ? '已复制' : '复制链接'}
              </button>
              <button className="secondary-button" type="button" onClick={() => setShowQr((current) => !current)}>
                <QrCode aria-hidden="true" />{showQr ? '收起二维码' : '显示二维码'}
              </button>
            </div>
            {showQr ? (
              <div className="create-share-result__qr">
                <ShareLinkQrCode
                  value={linkShareUrl(created)}
                  label={`${linkDisplayLabel(created)} 的分享二维码`}
                  size={156}
                />
              </div>
            ) : null}
          </div>
        )}

        {busy ? <p className="create-share-busy" role="status"><LoaderCircle className="spin" />正在请求 Koofr…</p> : null}
        {error ? <p className="settings-error" role="alert">{error}</p> : null}
      </div>
    </Modal>
  )
}
