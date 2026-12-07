import { encode } from 'uqr'
import type { PublicLink } from '../../types/backend'
import { formatModified } from '../../utils/format'

const DATE_TIME_LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/
const CUSTOM_LINK_PASSWORD_PATTERN = /^[A-Za-z0-9]{6,16}$/

export interface LinkExpirationSummary {
  readonly status: 'never' | 'active' | 'expired'
  readonly label: string
}

export function linkDisplayLabel(link: Pick<PublicLink, 'name' | 'path'>): string {
  return link.name || link.path
}

export function linkShareUrl(link: Pick<PublicLink, 'shortUrl' | 'url'>): string {
  return link.shortUrl || link.url
}

export function isLinkExpired(link: Pick<PublicLink, 'validTo'>, now = Date.now()): boolean {
  return typeof link.validTo === 'number' && Number.isFinite(link.validTo) && link.validTo > 0 && link.validTo <= now
}

export function formatLinkExpiration(
  link: Pick<PublicLink, 'validTo'>,
  now = Date.now(),
): LinkExpirationSummary {
  if (typeof link.validTo !== 'number' || !Number.isFinite(link.validTo) || link.validTo <= 0) {
    return { status: 'never', label: '永不过期' }
  }
  const formatted = formatModified(link.validTo)
  if (link.validTo <= now) {
    return { status: 'expired', label: `已过期 · ${formatted}` }
  }
  return { status: 'active', label: `到期于 ${formatted}` }
}

/**
 * Resolves the Koofr directory path to open in "我的文件" when jumping from a share link.
 * Receive links point directly to a folder (Koofr may include a trailing slash, which
 * `RemotePath::parse` rejects), while download links open the parent directory containing the item.
 */
export function resolveLinkTargetDirectory(link: Pick<PublicLink, 'path' | 'kind'>): string {
  const segments = link.path.split('/').filter(Boolean)
  if (segments.length === 0) return '/'
  if (link.kind === 'upload') return `/${segments.join('/')}`
  return segments.length <= 1 ? '/' : `/${segments.slice(0, -1).join('/')}`
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0')
}

export function toDateTimeLocalValue(ms: number): string {
  if (!Number.isFinite(ms)) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = padTwo(date.getMonth() + 1)
  const day = padTwo(date.getDate())
  const hours = padTwo(date.getHours())
  const minutes = padTwo(date.getMinutes())
  return `${year}-${month}-${day}T${hours}:${minutes}`
}

export function parseDateTimeLocalValue(value: string): number | null {
  const match = DATE_TIME_LOCAL_PATTERN.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hours = Number(match[4])
  const minutes = Number(match[5])
  const date = new Date(year, month - 1, day, hours, minutes, 0, 0)
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
    || date.getHours() !== hours
    || date.getMinutes() !== minutes
  ) {
    return null
  }
  return date.getTime()
}

export function isValidCustomLinkPassword(password: string): boolean {
  return CUSTOM_LINK_PASSWORD_PATTERN.test(password)
}

export function buildQrSvgData(value: string): { size: number; path: string } | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const qr = encode(trimmed, { ecc: 'M', border: 4 })
  const segments: string[] = []
  for (let y = 0; y < qr.size; y += 1) {
    const row = qr.data[y]
    let x = 0
    while (x < qr.size) {
      if (!row[x]) {
        x += 1
        continue
      }
      const start = x
      while (x < qr.size && row[x]) {
        x += 1
      }
      segments.push(`M${start} ${y}h${x - start}v1h-${x - start}z`)
    }
  }
  return { size: qr.size, path: segments.join('') }
}
