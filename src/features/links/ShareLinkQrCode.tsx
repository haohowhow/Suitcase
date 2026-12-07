import { useMemo } from 'react'
import { buildQrSvgData } from './linkUtils'

interface ShareLinkQrCodeProps {
  readonly value: string
  readonly label: string
  readonly size?: number
}

export function ShareLinkQrCode({ value, label, size = 196 }: ShareLinkQrCodeProps) {
  const qr = useMemo(() => buildQrSvgData(value), [value])
  if (!qr) return null

  return (
    <svg
      className="share-qr-svg"
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      width={size}
      height={size}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={qr.size} height={qr.size} fill="#ffffff" />
      <path d={qr.path} fill="#111827" />
    </svg>
  )
}
