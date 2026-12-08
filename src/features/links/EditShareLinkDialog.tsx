import { Copy, Download, Eye, EyeOff, LoaderCircle, Upload } from 'lucide-react'
import { useState } from 'react'
import { Modal } from '../../components/Modal'
import { commandErrorMessage } from '../../services/koofr'
import { publicLinks } from '../../services/publicLinks'
import type { PublicLink, PublicLinkValidityUpdate } from '../../types/backend'
import {
  formatLinkExpiration,
  isValidCustomLinkPassword,
  linkDisplayLabel,
  linkShareUrl,
  parseDateTimeLocalValue,
  toDateTimeLocalValue,
} from './linkUtils'

type ValidityChoice = 'keep' | 'never' | '1' | '7' | '30' | '90' | '365' | 'custom'
type PasswordChoice = 'keep' | 'reset' | 'set' | 'remove'

const MILLIS_PER_DAY = 86_400_000
const MAX_CUSTOM_EXPIRE_DAYS = 3_650

interface EditShareLinkDialogProps {
  readonly mountId: string
  readonly link: PublicLink
  readonly onUpdated: (link: PublicLink) => void
  readonly onSavedWithoutSecret?: () => void
  readonly onClose: () => void
}

export function EditShareLinkDialog({
  mountId,
  link,
  onUpdated,
  onSavedWithoutSecret,
  onClose,
}: EditShareLinkDialogProps) {
  const [currentLink, setCurrentLink] = useState(link)
  const [validityChoice, setValidityChoice] = useState<ValidityChoice>('keep')
  const [customExpiry, setCustomExpiry] = useState(() => {
    const initialMs = link.validTo && link.validTo > Date.now()
      ? link.validTo
      : Date.now() + 7 * MILLIS_PER_DAY
    return toDateTimeLocalValue(initialMs)
  })
  const [passwordChoice, setPasswordChoice] = useState<PasswordChoice>('keep')
  const [customPassword, setCustomPassword] = useState('')
  const [showCustomPassword, setShowCustomPassword] = useState(false)
  const [showKnownPassword, setShowKnownPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [savedSecret, setSavedSecret] = useState<{ password: string; kind: 'reset' | 'set' } | null>(null)
  const [copiedField, setCopiedField] = useState<'url' | 'password' | null>(null)

  const label = linkDisplayLabel(currentLink)
  const url = linkShareUrl(currentLink)
  const expiration = formatLinkExpiration(currentLink)
  const hasChanges = validityChoice !== 'keep' || passwordChoice !== 'keep'
  const canRemovePassword = currentLink.hasPassword && !currentLink.passwordRequired

  const copyText = async (value: string, field: 'url' | 'password') => {
    setError('')
    try {
      await navigator.clipboard.writeText(value)
      setCopiedField(field)
    } catch {
      setError('无法自动复制，请选中内容后手动复制。')
    }
  }

  const handleSave = async () => {
    let validityPayload: PublicLinkValidityUpdate | null = null
    const now = Date.now()

    if (validityChoice === 'never') {
      validityPayload = { mode: 'never' }
    } else if (validityChoice === 'custom') {
      const parsed = parseDateTimeLocalValue(customExpiry)
      if (parsed === null || parsed <= now) {
        setError('请选择晚于当前时间的有效期。')
        return
      }
      if (parsed > now + MAX_CUSTOM_EXPIRE_DAYS * MILLIS_PER_DAY) {
        setError('自定义有效期不能超过 10 年。')
        return
      }
      validityPayload = { mode: 'expireAt', validTo: parsed }
    } else if (validityChoice !== 'keep') {
      validityPayload = { mode: 'expireDays', days: Number(validityChoice) }
    }

    if (passwordChoice === 'set' && !isValidCustomLinkPassword(customPassword)) {
      setError('分享密码需为 6 至 16 位英文字母或数字。')
      return
    }

    setBusy(true)
    setError('')
    try {
      let latest = currentLink

      if (validityPayload) {
        const updated = await publicLinks.updateValidity(
          mountId,
          latest.id,
          latest.kind,
          validityPayload,
        )
        latest = updated.hasPassword && !updated.generatedPassword && latest.generatedPassword
          ? { ...updated, generatedPassword: latest.generatedPassword }
          : updated
        setCurrentLink(latest)
        onUpdated(latest)
        setValidityChoice('keep')
      }

      if (passwordChoice === 'reset') {
        const updated = await publicLinks.updatePassword(
          mountId,
          latest.id,
          latest.kind,
          { mode: 'reset' },
        )
        latest = updated
        setCurrentLink(latest)
        onUpdated(latest)
        setPasswordChoice('keep')
        if (updated.generatedPassword) {
          setSavedSecret({ password: updated.generatedPassword, kind: 'reset' })
          return
        }
      } else if (passwordChoice === 'set') {
        const submittedPassword = customPassword
        const updated = await publicLinks.updatePassword(
          mountId,
          latest.id,
          latest.kind,
          { mode: 'set', password: submittedPassword },
        )
        setCustomPassword('')
        const finalLink: PublicLink = {
          ...updated,
          generatedPassword: updated.generatedPassword ?? submittedPassword,
        }
        latest = finalLink
        setCurrentLink(finalLink)
        onUpdated(finalLink)
        setPasswordChoice('keep')
        setSavedSecret({ password: finalLink.generatedPassword!, kind: 'set' })
        return
      } else if (passwordChoice === 'remove') {
        const updated = await publicLinks.updatePassword(
          mountId,
          latest.id,
          latest.kind,
          { mode: 'remove' },
        )
        latest = updated
        setCurrentLink(latest)
        onUpdated(latest)
        setPasswordChoice('keep')
      }

      onSavedWithoutSecret?.()
      onClose()
    } catch (saveError) {
      setError(commandErrorMessage(saveError, '无法更新分享链接设置。'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="编辑分享链接"
      actionLabel={savedSecret ? '完成' : busy ? '正在保存…' : '保存更改'}
      actionDisabled={busy || (!savedSecret && !hasChanges)}
      secondaryActionLabel={savedSecret ? undefined : '取消'}
      secondaryActionDisabled={busy}
      onClose={onClose}
      onAction={savedSecret ? onClose : () => void handleSave()}
    >
      <div className="edit-share-dialog">
        <div className="create-share-target">
          <span aria-hidden="true">{currentLink.kind === 'upload' ? <Upload /> : <Download />}</span>
          <span>
            <strong translate="no">{label}</strong>
            <small translate="no">{currentLink.path}</small>
          </span>
        </div>

        {savedSecret ? (
          <div className="create-share-result" role="status">
            <strong>分享密码已更新</strong>
            <small>
              {savedSecret.kind === 'reset'
                ? '系统已生成新的一次性分享密码，请及时复制保存。'
                : '已启用新的自定义分享密码，请妥善保存。'}
            </small>
            <input
              aria-label="更新后的分享密码"
              value={savedSecret.password}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
            <div className="edit-share-result-actions">
              <button
                className="secondary-button"
                type="button"
                onClick={() => void copyText(savedSecret.password, 'password')}
              >
                <Copy aria-hidden="true" />
                {copiedField === 'password' ? '已复制密码' : '复制密码'}
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void copyText(url, 'url')}
              >
                <Copy aria-hidden="true" />
                {copiedField === 'url' ? '已复制' : '复制链接'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <section className="edit-share-section">
              <div className="edit-share-section__header">
                <span>有效期</span>
                <span className={`share-link-pill share-link-pill--expiry${expiration.status === 'expired' ? ' share-link-pill--expired' : ''}`}>
                  {expiration.label}
                </span>
              </div>
              <label className="create-share-kind">
                修改有效期
                <select
                  aria-label="修改有效期"
                  value={validityChoice}
                  disabled={busy}
                  onChange={(event) => {
                    setValidityChoice(event.target.value as ValidityChoice)
                    setError('')
                  }}
                >
                  <option value="keep">保持当前有效期</option>
                  <option value="never">永不过期</option>
                  <option value="1">1 天后到期</option>
                  <option value="7">7 天后到期</option>
                  <option value="30">30 天后到期</option>
                  <option value="90">90 天后到期</option>
                  <option value="365">365 天后到期</option>
                  <option value="custom">自定义到期时间</option>
                </select>
              </label>
              {validityChoice === 'custom' ? (
                <label className="create-share-kind">
                  自定义到期时间
                  <input
                    className="edit-share-input"
                    type="datetime-local"
                    aria-label="自定义到期时间"
                    value={customExpiry}
                    disabled={busy}
                    onChange={(event) => {
                      setCustomExpiry(event.target.value)
                      setError('')
                    }}
                  />
                </label>
              ) : null}
              <small className="edit-share-hint">部分免费账户可能受 Koofr 最长有效期限制。</small>
            </section>

            <section className="edit-share-section">
              <div className="edit-share-section__header">
                <span>访问密码</span>
                <span className={`share-link-pill${currentLink.hasPassword ? ' share-link-pill--lock' : ''}`}>
                  {currentLink.hasPassword ? '受密码保护' : '未设置密码'}
                </span>
              </div>

              {currentLink.generatedPassword ? (
                <div className="edit-share-password-row">
                  <input
                    aria-label="当前分享密码"
                    type={showKnownPassword ? 'text' : 'password'}
                    value={currentLink.generatedPassword}
                    readOnly
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <button
                    className="icon-button icon-button--bordered"
                    type="button"
                    aria-label={showKnownPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowKnownPassword((current) => !current)}
                  >
                    {showKnownPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => void copyText(currentLink.generatedPassword!, 'password')}
                  >
                    <Copy aria-hidden="true" />
                    {copiedField === 'password' ? '已复制密码' : '复制密码'}
                  </button>
                </div>
              ) : null}

              <label className="create-share-kind">
                修改密码设置
                <select
                  aria-label="修改密码设置"
                  value={passwordChoice}
                  disabled={busy}
                  onChange={(event) => {
                    setPasswordChoice(event.target.value as PasswordChoice)
                    setError('')
                  }}
                >
                  <option value="keep">保持当前密码设置</option>
                  <option value="reset">{currentLink.hasPassword ? '重置为随机密码' : '生成随机密码'}</option>
                  <option value="set">设置自定义密码</option>
                  {canRemovePassword ? <option value="remove">移除密码保护</option> : null}
                </select>
              </label>

              {currentLink.passwordRequired ? (
                <small className="edit-share-hint">Koofr 要求此文件必须启用密码保护，无法移除密码。</small>
              ) : null}

              {passwordChoice === 'set' ? (
                <div className="edit-share-custom-password">
                  <label className="create-share-kind">
                    自定义分享密码
                    <div className="edit-share-password-row">
                      <input
                        className="edit-share-input"
                        type={showCustomPassword ? 'text' : 'password'}
                        aria-label="自定义分享密码"
                        maxLength={16}
                        placeholder="输入 6–16 位字母或数字"
                        value={customPassword}
                        disabled={busy}
                        onChange={(event) => {
                          setCustomPassword(event.target.value)
                          setError('')
                        }}
                      />
                      <button
                        className="icon-button icon-button--bordered"
                        type="button"
                        aria-label={showCustomPassword ? '隐藏密码' : '显示密码'}
                        onClick={() => setShowCustomPassword((current) => !current)}
                      >
                        {showCustomPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                  </label>
                  <small className="edit-share-hint">仅支持 6 至 16 位英文字母或数字；自定义密码需 Koofr 付费方案。</small>
                </div>
              ) : null}
            </section>
          </>
        )}

        {busy ? <p className="create-share-busy" role="status"><LoaderCircle className="spin" />正在请求 Koofr…</p> : null}
        {error ? <p className="settings-error" role="alert">{error}</p> : null}
      </div>
    </Modal>
  )
}
