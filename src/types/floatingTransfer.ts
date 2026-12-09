import type { SkinId, ThemeId } from '../theme'
import type { InterfaceLanguage } from './backend'

export type FloatingTransferMode = 'active' | 'attention' | 'offline' | 'paused' | 'idle'
export type FloatingTransferDirection = 'upload' | 'download' | 'mixed' | null
export type FloatingActivityKind = 'transfer' | 'sync' | 'mixed' | 'none'

export interface FloatingTransferSummary {
  readonly mode: FloatingTransferMode
  readonly direction: FloatingTransferDirection
  readonly percent: number | null
  readonly taskCount: number
  readonly activityKind: FloatingActivityKind
  readonly syncPairCount: number
  readonly syncIssueCount: number
  readonly uploadBytesPerSecond: number
  readonly downloadBytesPerSecond: number
}

export interface FloatingTransferSnapshot extends FloatingTransferSummary {
  readonly completionVersion: number
  readonly language: InterfaceLanguage
  readonly reduceMotion: boolean
  readonly themeId: ThemeId
  readonly skinId?: SkinId
  readonly compactEnabled: boolean
  readonly clickToggleEnabled: boolean
  readonly doubleClickOpenEnabled: boolean
  readonly resumablePausedCount: number
}
