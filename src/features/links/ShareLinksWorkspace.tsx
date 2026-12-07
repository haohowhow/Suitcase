import {
  Clipboard,
  Copy,
  Download,
  FolderOpen,
  LoaderCircle,
  Lock,
  QrCode,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useLatestRef } from '../../hooks/useLatestRef'
import { commandErrorMessage } from '../../services/koofr'
import { publicLinks } from '../../services/publicLinks'
import { hasOpenDialog, isPrimaryMod, isRefreshShortcut } from '../../shortcuts'
import type { KoofrMount, PublicLink } from '../../types/backend'
import { EditShareLinkDialog } from './EditShareLinkDialog'
import { ShareLinkQrDialog } from './ShareLinkQrDialog'
import {
  formatLinkExpiration,
  linkDisplayLabel,
  linkShareUrl,
  resolveLinkTargetDirectory,
} from './linkUtils'

interface ShareLinksWorkspaceProps {
  readonly mounts: readonly KoofrMount[]
  readonly headerTabs?: ReactNode
  readonly onOpenLocation?: (mountId: string, path: string) => void
  readonly onNotice?: (message: string) => void
}

function initialMountId(mounts: readonly KoofrMount[]) {
  return mounts.find((mount) => mount.isPrimary)?.id ?? mounts[0]?.id ?? ''
}

function linkCompositeKey(link: Pick<PublicLink, 'kind' | 'id'>): string {
  return `${link.kind}:${link.id}`
}

function sameLink(left: Pick<PublicLink, 'kind' | 'id'>, right: Pick<PublicLink, 'kind' | 'id'>): boolean {
  return left.id === right.id && left.kind === right.kind
}

export function ShareLinksWorkspace({
  mounts,
  headerTabs,
  onOpenLocation,
  onNotice,
}: ShareLinksWorkspaceProps) {
  const [mountId, setMountId] = useState(() => initialMountId(mounts))
  const [links, setLinks] = useState<PublicLink[]>([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmingKey, setConfirmingKey] = useState('')
  const [copiedKey, setCopiedKey] = useState('')
  const [editingLink, setEditingLink] = useState<PublicLink | null>(null)
  const [qrLink, setQrLink] = useState<PublicLink | null>(null)
  const deferredQuery = useDeferredValue(query)
  const filterInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!mountId || !mounts.some((mount) => mount.id === mountId)) {
      const next = initialMountId(mounts)
      if (next) setMountId(next)
    }
  }, [mountId, mounts])

  const filteredLinks = useMemo(() => {
    const normalized = deferredQuery.trim().toLocaleLowerCase('zh-CN')
    if (!normalized) return links
    return links.filter((link) => (
      link.name.toLocaleLowerCase('zh-CN').includes(normalized)
      || link.path.toLocaleLowerCase('zh-CN').includes(normalized)
      || linkShareUrl(link).toLocaleLowerCase('zh-CN').includes(normalized)
    ))
  }, [deferredQuery, links])

  const groupedLinks = useMemo(() => ({
    download: filteredLinks.filter((link) => link.kind === 'download'),
    upload: filteredLinks.filter((link) => link.kind === 'upload'),
  }), [filteredLinks])

  const loadLinks = useCallback(async () => {
    if (!mountId) return
    setLoading(true)
    setError('')
    setConfirmingKey('')
    setEditingLink(null)
    setQrLink(null)
    try {
      setLinks(await publicLinks.list(mountId))
    } catch (loadError) {
      setLinks([])
      setError(commandErrorMessage(loadError, '无法读取分享链接。'))
    } finally {
      setLoading(false)
    }
  }, [mountId])

  useEffect(() => {
    void loadLinks()
  }, [loadLinks])

  const shortcutState = useLatestRef({ loading, busy, mountId, loadLinks })
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || hasOpenDialog()) return
      if (isPrimaryMod(event) && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        filterInputRef.current?.focus()
        filterInputRef.current?.select()
        return
      }
      if (isRefreshShortcut(event)) {
        event.preventDefault()
        const s = shortcutState.current
        if (!s.loading && !s.busy && s.mountId) void s.loadLinks()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [shortcutState])

  const removeLink = async (link: PublicLink) => {
    const key = linkCompositeKey(link)
    if (confirmingKey !== key) {
      setConfirmingKey(key)
      return
    }
    setBusy(true)
    setError('')
    try {
      await publicLinks.remove(mountId, link.id, link.kind)
      setLinks((current) => current.filter((candidate) => !sameLink(candidate, link)))
      setConfirmingKey('')
    } catch (removeError) {
      setError(commandErrorMessage(removeError, '无法撤销分享链接。'))
    } finally {
      setBusy(false)
    }
  }

  const copyLink = async (link: PublicLink) => {
    try {
      await navigator.clipboard.writeText(linkShareUrl(link))
      setCopiedKey(linkCompositeKey(link))
    } catch {
      setError('无法自动复制，请选中地址后手动复制。')
    }
  }

  const handleLinkUpdated = useCallback((updated: PublicLink) => {
    setLinks((current) => current.map((candidate) => (
      sameLink(candidate, updated) ? updated : candidate
    )))
    setEditingLink((current) => (current && sameLink(current, updated) ? updated : current))
    setQrLink((current) => (current && sameLink(current, updated) ? updated : current))
  }, [])

  const handleOpenLinkDirectory = useCallback((link: PublicLink) => {
    if (!onOpenLocation || !mountId) return
    onOpenLocation(mountId, resolveLinkTargetDirectory(link))
  }, [mountId, onOpenLocation])

  return (
    <main className="workspace links-workspace" aria-label="分享链接">
      <div className="workspace__topbar links-workspace__topbar">
        {headerTabs ?? null}
        <label className="search-box collection-search">
          <Search size={15} strokeWidth={1.8} />
          <input
            ref={filterInputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              event.preventDefault()
              if (query) setQuery('')
              else event.currentTarget.blur()
            }}
            placeholder="筛选分享链接"
            aria-label="筛选分享链接"
          />
        </label>
        <div className="top-actions">
          <select
            className="mount-select"
            value={mountId}
            aria-label="存储位置"
            disabled={busy || mounts.length === 0}
            onChange={(event) => setMountId(event.target.value)}
          >
            {mounts.map((mount) => (
              <option translate="no" key={mount.id} value={mount.id}>{mount.name}</option>
            ))}
          </select>
          <button
            className="icon-button icon-button--bordered"
            type="button"
            aria-label="刷新分享链接"
            title="刷新 (F5)"
            disabled={loading || busy || !mountId}
            onClick={() => void loadLinks()}
          >
            <RefreshCw className={loading ? 'icon-spin' : ''} size={15} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      <div className="workspace__heading-row">
        <header className="workspace__heading">
          <h1>分享链接</h1>
          <p>
            管理已创建的公开下载链接和接收文件链接 · {links.length} 个链接
          </p>
        </header>
      </div>

      <div className="links-workspace__body">
        <p className="links-workspace__tip">
          创建新链接时，请先在“我的文件”中选中文件或文件夹，再点击“分享”。
        </p>

        {error ? <p className="settings-error" role="alert">{error}</p> : null}

        {loading ? (
          <div className="share-links-loading" role="status">
            <LoaderCircle className="spin" />
            正在读取分享链接…
          </div>
        ) : (
          <div className="share-link-groups">
            <LinkGroup
              title="下载链接"
              emptyText={query ? '没有匹配的下载链接' : '还没有下载链接'}
              icon={<Download />}
              links={groupedLinks.download}
              busy={busy}
              confirmingKey={confirmingKey}
              copiedKey={copiedKey}
              onCopy={copyLink}
              onShowQr={setQrLink}
              onEdit={setEditingLink}
              onOpenLocation={onOpenLocation ? handleOpenLinkDirectory : undefined}
              onRemove={removeLink}
            />
            <LinkGroup
              title="接收文件链接"
              emptyText={query ? '没有匹配的接收文件链接' : '还没有接收文件链接'}
              icon={<Upload />}
              links={groupedLinks.upload}
              busy={busy}
              confirmingKey={confirmingKey}
              copiedKey={copiedKey}
              onCopy={copyLink}
              onShowQr={setQrLink}
              onEdit={setEditingLink}
              onOpenLocation={onOpenLocation ? handleOpenLinkDirectory : undefined}
              onRemove={removeLink}
            />
          </div>
        )}
      </div>

      {editingLink ? (
        <EditShareLinkDialog
          key={linkCompositeKey(editingLink)}
          mountId={mountId}
          link={editingLink}
          onUpdated={handleLinkUpdated}
          onSavedWithoutSecret={() => onNotice?.('已更新分享链接设置')}
          onClose={() => setEditingLink(null)}
        />
      ) : null}

      {qrLink ? (
        <ShareLinkQrDialog
          key={linkCompositeKey(qrLink)}
          link={qrLink}
          onClose={() => setQrLink(null)}
        />
      ) : null}
    </main>
  )
}

interface LinkGroupProps {
  readonly title: string
  readonly emptyText: string
  readonly icon: ReactNode
  readonly links: readonly PublicLink[]
  readonly busy: boolean
  readonly confirmingKey: string
  readonly copiedKey: string
  readonly onCopy: (link: PublicLink) => Promise<void>
  readonly onShowQr: (link: PublicLink) => void
  readonly onEdit: (link: PublicLink) => void
  readonly onOpenLocation?: (link: PublicLink) => void
  readonly onRemove: (link: PublicLink) => Promise<void>
}

function LinkGroup({
  title,
  emptyText,
  icon,
  links,
  busy,
  confirmingKey,
  copiedKey,
  onCopy,
  onShowQr,
  onEdit,
  onOpenLocation,
  onRemove,
}: LinkGroupProps) {
  return (
    <section className="share-link-group">
      <h3>
        {icon}
        {title}
        <span>{links.length}</span>
      </h3>
      {links.length === 0 ? (
        <p className="share-link-empty">
          <Clipboard aria-hidden="true" />
          {emptyText}
        </p>
      ) : (
        <div className="share-link-group__list">
          {links.map((link) => {
            const key = linkCompositeKey(link)
            const label = linkDisplayLabel(link)
            const url = linkShareUrl(link)
            const expiration = formatLinkExpiration(link)

            return (
              <article className="share-link-card" key={key}>
                <div className="share-link-card__header">
                  <div className="share-link-card__title">
                    <strong translate="no">{label}</strong>
                    <span
                      className={`share-link-pill share-link-pill--expiry${expiration.status === 'expired' ? ' share-link-pill--expired' : ''}`}
                    >
                      {expiration.label}
                    </span>
                    {link.hasPassword ? (
                      <span className="share-link-pill share-link-pill--lock">
                        <Lock aria-hidden="true" />
                        受密码保护
                      </span>
                    ) : null}
                  </div>
                  <div className="share-link-card__meta">
                    <span className="share-link-card__path" translate="no" title={link.path}>
                      {link.path}
                    </span>
                    <span>已访问 {link.counter} 次</span>
                  </div>
                </div>
                <div className="share-link-card__bar">
                  <input
                    aria-label={`${label} 的链接地址`}
                    value={url}
                    readOnly
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <span className="share-link-card__actions">
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={busy}
                      onClick={() => void onCopy(link)}
                    >
                      <Copy aria-hidden="true" />
                      {copiedKey === key ? '已复制' : '复制'}
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      aria-label={`查看 ${label} 的二维码`}
                      disabled={busy}
                      onClick={() => onShowQr(link)}
                    >
                      <QrCode aria-hidden="true" />
                      二维码
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      aria-label={`编辑 ${label}`}
                      disabled={busy}
                      onClick={() => onEdit(link)}
                    >
                      <SlidersHorizontal aria-hidden="true" />
                      编辑
                    </button>
                    {onOpenLocation ? (
                      <button
                        className="secondary-button"
                        type="button"
                        aria-label={`打开 ${label} 所在目录`}
                        title="跳转到原文件所在目录"
                        disabled={busy}
                        onClick={() => onOpenLocation(link)}
                      >
                        <FolderOpen aria-hidden="true" />
                        所在目录
                      </button>
                    ) : null}
                    <button
                      className="danger-button"
                      type="button"
                      aria-label={`${confirmingKey === key ? '确认撤销' : '撤销'} ${label}`}
                      disabled={busy}
                      onClick={() => void onRemove(link)}
                    >
                      <Trash2 aria-hidden="true" />
                      {confirmingKey === key ? '再次点击确认' : '撤销'}
                    </button>
                  </span>
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
