import { describe, expect, it } from 'vitest'
import {
  buildQrSvgData,
  formatLinkExpiration,
  isLinkExpired,
  isValidCustomLinkPassword,
  parseDateTimeLocalValue,
  resolveLinkTargetDirectory,
  toDateTimeLocalValue,
} from './linkUtils'

describe('linkUtils', () => {
  it('resolves target directories for download and receive links', () => {
    expect(resolveLinkTargetDirectory({ kind: 'download', path: '/report.pdf' })).toBe('/')
    expect(resolveLinkTargetDirectory({ kind: 'download', path: '/Docs/Q1/report.pdf' })).toBe('/Docs/Q1')
    expect(resolveLinkTargetDirectory({ kind: 'download', path: '/Docs/Archive' })).toBe('/Docs')
    expect(resolveLinkTargetDirectory({ kind: 'upload', path: '/incoming/' })).toBe('/incoming')
    expect(resolveLinkTargetDirectory({ kind: 'upload', path: '/Projects/Drop/' })).toBe('/Projects/Drop')
    expect(resolveLinkTargetDirectory({ kind: 'upload', path: '/' })).toBe('/')
  })

  it('formats never, active, and expired link expirations', () => {
    const now = 1_700_000_000_000
    expect(formatLinkExpiration({ validTo: undefined }, now)).toEqual({
      status: 'never',
      label: '永不过期',
    })
    expect(formatLinkExpiration({ validTo: 0 }, now)).toEqual({
      status: 'never',
      label: '永不过期',
    })

    const active = formatLinkExpiration({ validTo: now + 86_400_000 }, now)
    expect(active.status).toBe('active')
    expect(active.label.startsWith('到期于 ')).toBe(true)
    expect(isLinkExpired({ validTo: now + 86_400_000 }, now)).toBe(false)

    const expired = formatLinkExpiration({ validTo: now - 1_000 }, now)
    expect(expired.status).toBe('expired')
    expect(expired.label.startsWith('已过期 · ')).toBe(true)
    expect(isLinkExpired({ validTo: now - 1_000 }, now)).toBe(true)
  })

  it('round-trips local datetime values and rejects invalid dates', () => {
    const localMs = new Date(2027, 4, 15, 14, 30, 0, 0).getTime()
    const formatted = toDateTimeLocalValue(localMs)
    expect(formatted).toBe('2027-05-15T14:30')
    expect(parseDateTimeLocalValue(formatted)).toBe(localMs)

    expect(parseDateTimeLocalValue('')).toBeNull()
    expect(parseDateTimeLocalValue('2027-02-30T10:00')).toBeNull()
    expect(parseDateTimeLocalValue('not-a-date')).toBeNull()
  })

  it('validates custom alphanumeric link passwords of 6 to 16 chars', () => {
    expect(isValidCustomLinkPassword('Abc123')).toBe(true)
    expect(isValidCustomLinkPassword('A1b2C3d4E5f6G7h8')).toBe(true)
    expect(isValidCustomLinkPassword('12345')).toBe(false)
    expect(isValidCustomLinkPassword('A1b2C3d4E5f6G7h89')).toBe(false)
    expect(isValidCustomLinkPassword('Abc12!')).toBe(false)
  })

  it('generates compact QR SVG path data', () => {
    const qr = buildQrSvgData('https://k00.fr/report')
    expect(qr).not.toBeNull()
    expect(qr!.size).toBeGreaterThan(21)
    expect(qr!.path).toContain('M')
    expect(buildQrSvgData('   ')).toBeNull()
  })
})
