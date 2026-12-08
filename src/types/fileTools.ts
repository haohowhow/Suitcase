export type ScanFileToolId = 'usage' | 'insights' | 'empty' | 'duplicates'
export type FileToolId = ScanFileToolId | 'rename'

export type FileCategory =
  | 'video'
  | 'image'
  | 'audio'
  | 'document'
  | 'archive'
  | 'code'
  | 'disk'
  | 'executable'
  | 'database'
  | 'font'
  | 'other'

export interface FileToolsMount {
  readonly id: string
  readonly name: string
  readonly online: boolean
  readonly primary: boolean
}

export interface FileToolsMountListing {
  readonly mounts: readonly FileToolsMount[]
  readonly sharedUnavailable: boolean
}

export interface FileToolsScope {
  readonly mountId: string
  readonly path: string
}

export interface FileToolsEntryId {
  readonly scope: number
  readonly entry: number
}

export interface FileToolsEntry {
  readonly id: FileToolsEntryId
  readonly path: string
  readonly size: number
  readonly files: number
  readonly directory: boolean
  readonly canBrowse: boolean
  readonly complete: boolean
  readonly removable: boolean
  readonly modified?: number | null
  readonly category?: FileCategory | null
}

export interface FileToolsCandidate {
  readonly size: number
  readonly estimatedBytes: number
  readonly failedEntries: number
  readonly entries: readonly FileToolsEntry[]
}

export interface ExtensionBreakdown {
  readonly extension: string
  readonly files: number
  readonly bytes: number
}

export interface TypeBreakdownItem {
  readonly category: FileCategory
  readonly files: number
  readonly bytes: number
  readonly topExtensions: readonly ExtensionBreakdown[]
}

export interface FileToolsInsightsSummary {
  readonly largestFile: FileToolsEntry | null
  readonly largeFiles100mCount: number
  readonly largeFiles100mBytes: number
  readonly cold180dCount: number
  readonly cold180dBytes: number
  readonly cold365dCount: number
  readonly cold365dBytes: number
  readonly unknownModifiedCount: number
  readonly typeBreakdown: readonly TypeBreakdownItem[]
  readonly initialLargest?: FileToolsInsightsPage | null
  readonly initialCold?: FileToolsInsightsPage | null
}

export interface FileToolsResults {
  readonly cachedFolders: number
  readonly mounts: readonly FileToolsMount[]
  readonly roots: readonly FileToolsEntry[]
  readonly emptyFolders: readonly FileToolsEntry[]
  readonly duplicates: readonly (readonly FileToolsEntry[])[]
  readonly candidates: readonly FileToolsCandidate[]
  readonly insights: FileToolsInsightsSummary
}

export interface FileToolsProgress {
  readonly folders: number
  readonly bytes: number
}

export type InsightsQueryMode = 'largest' | 'cold'
export type InsightsSort = 'sizeDesc' | 'modifiedAsc' | 'modifiedDesc'

export interface FileToolsInsightsQuery {
  readonly mode: InsightsQueryMode
  readonly minSize?: number
  readonly olderThanDays?: number
  readonly category?: FileCategory | null
  readonly mountScope?: number | null
  readonly search?: string
  readonly sort?: InsightsSort
  readonly offset?: number
  readonly limit?: number
}

export interface FileToolsInsightsPage {
  readonly totalCount: number
  readonly totalBytes: number
  readonly items: readonly FileToolsEntry[]
  readonly hasMore: boolean
}

export type BatchRenameProtectedReason = 'vault' | 'splitPackage'

export interface BatchRenameSourceEntry {
  readonly name: string
  readonly path: string
  readonly directory: boolean
  readonly size: number
  readonly modified: number | null
  readonly contentType: string
  readonly protectedReason: BatchRenameProtectedReason | null
}

export interface BatchRenameListing {
  readonly mountId: string
  readonly path: string
  readonly folderProtectedReason: BatchRenameProtectedReason | null
  readonly entries: readonly BatchRenameSourceEntry[]
}

export interface BatchRenameRequestItem {
  readonly oldPath: string
  readonly newName: string
  readonly expectedModified: number | null
}

export interface BatchRenameProgress {
  readonly completed: number
  readonly total: number
}

export type BatchRenameItemStatus = 'renamed' | 'skipped' | 'failed' | 'cancelled'

export interface BatchRenameOutcome {
  readonly oldPath: string
  readonly newPath: string
  readonly status: BatchRenameItemStatus
  readonly errorCode: string | null
  readonly errorMessage: string | null
  readonly recoveryPaths: readonly string[]
}

export interface BatchRenameReport {
  readonly total: number
  readonly renamed: number
  readonly skipped: number
  readonly failed: number
  readonly cancelled: number
  readonly items: readonly BatchRenameOutcome[]
}
