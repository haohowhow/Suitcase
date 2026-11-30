import { ArrowDownToLine, Eye, FolderOpen, Search } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FileTypeIcon } from '../../components/FileTypeIcon'
import { Modal } from '../../components/Modal'
import { isPreviewableFile } from '../../preview'
import { commandErrorMessage, koofr } from '../../services/koofr'
import type { KoofrMount, LocatedFile } from '../../types/backend'
import { fileKind, formatBytes, formatModified, isDirectory, modifiedMilliseconds } from '../../utils/format'
import type { FileKind } from '../../types/files'

const TYPES: ReadonlyArray<{ value: string; name: string; kinds?: FileKind[] }> = [
  { value: '', name: '所有类型' },
  { value: 'file', name: '所有文件' },
  { value: 'folder', name: '文件夹', kinds: ['folder'] },
  { value: 'image', name: '图片', kinds: ['image'] },
  { value: 'video', name: '视频', kinds: ['video'] },
  { value: 'audio', name: '音频', kinds: ['audio'] },
  { value: 'document', name: '文档', kinds: ['pdf', 'docx', 'xlsx', 'pptx', 'ebook', 'text'] },
  { value: 'pdf', name: 'PDF', kinds: ['pdf'] },
  { value: 'spreadsheet', name: '表格', kinds: ['xlsx'] },
  { value: 'presentation', name: '演示文稿', kinds: ['pptx'] },
  { value: 'archive', name: '压缩包', kinds: ['archive'] },
  { value: 'code', name: '代码', kinds: ['code'] },
]

interface SearchRequest {
  query: string
  mountId: string | null
  folder: string | null
  type: string
  minimum: number | null
  maximum: number | null
  from: number | null
  before: number | null
}

interface CloudSearchDialogProps {
  mounts: KoofrMount[]
  currentMountId: string
  currentPath: string
  onClose: () => void
  onLocate: (file: LocatedFile) => void
  onPreview: (file: LocatedFile) => void
  onDownload: (file: LocatedFile) => void
}

function dateBoundary(value: string, followingDay = false) {
  if (!value) return null
  const date = new Date(`${value}T00:00:00`)
  if (followingDay) date.setDate(date.getDate() + 1)
  return date.getTime()
}

function matchesRequest(file: LocatedFile, request: SearchRequest) {
  const kinds = TYPES.find((type) => type.value === request.type)?.kinds
  if (kinds && !kinds.includes(fileKind(file))) return false
  if (request.type === 'file' && isDirectory(file)) return false
  if (request.minimum !== null || request.maximum !== null) {
    if (isDirectory(file) || file.size == null || file.size < 0) return false
    if (file.size < (request.minimum ?? 0) || file.size > (request.maximum ?? Infinity)) return false
  }
  if (request.from !== null || request.before !== null) {
    if (file.modified <= 0) return false
    const modified = modifiedMilliseconds(file.modified)
    if (modified < (request.from ?? 0) || modified >= (request.before ?? Infinity)) return false
  }
  return true
}

function resultKey(file: LocatedFile) {
  return JSON.stringify([file.mountId, file.path])
}

export function CloudSearchDialog({
  mounts, currentMountId, currentPath, onClose, onLocate, onPreview, onDownload,
}: CloudSearchDialogProps) {
  const formRef = useRef<HTMLFormElement>(null)
  const queryRef = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const [request, setRequest] = useState<SearchRequest | null>(null)
  const [files, setFiles] = useState<LocatedFile[]>([])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    queryRef.current?.focus()
    return () => { sequence.current += 1 }
  }, [])

  const load = async (criteria: SearchRequest, offset: number, append: boolean) => {
    const id = ++sequence.current
    setBusy(true)
    setError('')
    try {
      let cursor: number | null = offset
      for (let pageIndex = 0; cursor !== null && pageIndex < 8; pageIndex += 1) {
        const page = await koofr.searchFiles(criteria.query, criteria.mountId, criteria.folder, cursor)
        if (id !== sequence.current) return
        const matches = page.files.filter((file) => matchesRequest(file, criteria))
        cursor = page.nextOffset
        if (matches.length === 0) continue
        setFiles((previous) => {
          const unique = new Map((append ? previous : []).map((file) => [resultKey(file), file]))
          for (const file of matches) unique.set(resultKey(file), file)
          return [...unique.values()]
        })
        break
      }
      setNextOffset(cursor)
    } catch (failure) {
      if (id !== sequence.current) return
      setNextOffset(append ? offset : null)
      setError(commandErrorMessage(failure, '云端搜索失败，请稍后重试。'))
    } finally {
      if (id === sequence.current) setBusy(false)
    }
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => String(form.get(name) ?? '')
    const bytes = (name: string) => value(name) ? Number(value(name)) * 1024 ** 2 : null
    const scope = value('scope')
    const criteria: SearchRequest = {
      query: value('query').trim(),
      mountId: scope === 'current' ? currentMountId : scope.slice('mount:'.length) || null,
      folder: scope === 'current' ? currentPath : null,
      type: value('type'),
      minimum: bytes('minimum'),
      maximum: bytes('maximum'),
      from: dateBoundary(value('from')),
      before: dateBoundary(value('before'), true),
    }
    if ((criteria.minimum ?? 0) > (criteria.maximum ?? Infinity)) {
      setError('最小大小不能超过最大大小。')
      return
    }
    if ((criteria.from ?? 0) >= (criteria.before ?? Infinity)) {
      setError('开始日期不能晚于结束日期。')
      return
    }
    setRequest(criteria)
    setFiles([])
    setNextOffset(null)
    void load(criteria, 0, false)
  }

  return (
    <Modal title="云端搜索" className="cloud-search" extraWide onClose={onClose}
      actionLabel="搜索" onAction={() => formRef.current?.requestSubmit()}>
      <form ref={formRef} className="cloud-search__form" onSubmit={submit}>
        <label className="search-box cloud-search__query">
          <Search size={16} aria-hidden="true" />
          <input ref={queryRef} type="search" name="query" autoFocus maxLength={256}
            placeholder="输入文件或文件夹名称" aria-label="搜索关键词" />
        </label>
        <div className="cloud-search__filters">
          <label>搜索范围
            <select name="scope">
              <option value="">整个账户</option>
              {currentMountId && <option value="current">当前文件夹及子目录</option>}
              {mounts.map((mount) => (
                <option key={mount.id} value={`mount:${mount.id}`} translate="no">{mount.name}</option>
              ))}
            </select>
          </label>
          <label>文件类型
            <select name="type">{TYPES.map((type) => <option key={type.value} value={type.value}>{type.name}</option>)}</select>
          </label>
          <label>最小大小（MiB）<input name="minimum" type="number" min={0} step="any" /></label>
          <label>最大大小（MiB）<input name="maximum" type="number" min={0} step="any" /></label>
          <label>修改日期从<input name="from" type="date" /></label>
          <label>修改日期至<input name="before" type="date" /></label>
        </div>
        <button hidden type="submit">搜索</button>
      </form>
      {error && <p className="field-message field-message--error" role="alert">{error}</p>}
      <div className="cloud-search__results" aria-label="搜索结果" aria-busy={busy}>
        {files.map((file) => (
          <div className="cloud-search__result" key={resultKey(file)}>
            <FileTypeIcon kind={fileKind(file)} />
            <span>
              <strong translate="no" title={file.name}>{file.name}</strong>
              <small translate="no" title={file.path}>
                {file.mountName || mounts.find((mount) => mount.id === file.mountId)?.name || file.mountId} · {file.path}
              </small>
            </span>
            <small className="cloud-search__details">
              {!isDirectory(file) && formatBytes(file.size)} {formatModified(file.modified)}
            </small>
            <div className="row-actions">
              {isPreviewableFile(file) && (
                <button className="row-action" type="button" aria-label={`预览 ${file.name}`} title="预览"
                  onClick={() => onPreview(file)}><Eye size={15} /></button>
              )}
              <button className="row-action" type="button" aria-label={`下载 ${file.name}`} title="下载"
                onClick={() => onDownload(file)}><ArrowDownToLine size={15} /></button>
              <button className="row-action" type="button" aria-label={`定位 ${file.name} 所在文件夹`} title="定位到所在文件夹"
                onClick={() => onLocate(file)}><FolderOpen size={15} /></button>
            </div>
          </div>
        ))}
      </div>
      {busy && <p className="field-message" role="status">正在搜索云端…</p>}
      {!busy && !error && request && files.length === 0 && (
        <p className="field-message" role="status">{nextOffset === null ? '没有匹配的项目' : '已检查的结果中没有匹配的项目。'}</p>
      )}
      {!busy && request && nextOffset !== null && (
        <button className="secondary-button" type="button" onClick={() => void load(request, nextOffset, true)}>继续搜索</button>
      )}
    </Modal>
  )
}
