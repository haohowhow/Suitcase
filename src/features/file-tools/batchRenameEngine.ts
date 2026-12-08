import type { BatchRenameProtectedReason, BatchRenameSourceEntry } from '../../types/fileTools'

export type RenameSortOrder =
  | 'nameAsc'
  | 'nameDesc'
  | 'modifiedAsc'
  | 'modifiedDesc'
  | 'sizeDesc'
  | 'sizeAsc'

export type NumberingPosition = 'append' | 'prepend' | 'replace'

export interface BatchRenameRules {
  readonly keepExtension: boolean
  readonly find: string
  readonly replace: string
  readonly useRegex: boolean
  readonly caseSensitive: boolean
  readonly replaceAll: boolean
  readonly prefix: string
  readonly suffix: string
  readonly numberingEnabled: boolean
  readonly numberingPosition: NumberingPosition
  readonly numberingStart: number
  readonly numberingStep: number
  readonly numberingDigits: number
  readonly numberingSeparator: string
}

export const DEFAULT_BATCH_RENAME_RULES: BatchRenameRules = {
  keepExtension: true,
  find: '',
  replace: '',
  useRegex: false,
  caseSensitive: false,
  replaceAll: true,
  prefix: '',
  suffix: '',
  numberingEnabled: false,
  numberingPosition: 'append',
  numberingStart: 1,
  numberingStep: 1,
  numberingDigits: 2,
  numberingSeparator: '_',
}

export type PreviewStatus = 'renamed' | 'unchanged' | 'conflict' | 'invalid' | 'protected'

export interface BatchRenamePreviewRow {
  readonly entry: BatchRenameSourceEntry
  readonly selected: boolean
  readonly newName: string
  readonly status: PreviewStatus
  readonly reason: string
  readonly windowsWarning: string
  readonly changed: boolean
}

export interface BatchRenamePreviewSummary {
  readonly rows: readonly BatchRenamePreviewRow[]
  readonly regexError: string | null
  readonly selectedCount: number
  readonly changedCount: number
  readonly unchangedCount: number
  readonly conflictCount: number
  readonly invalidCount: number
  readonly protectedSelectedCount: number
  readonly canSubmit: boolean
}

const MAX_REMOTE_NAME_UTF16 = 255
const MAX_REMOTE_PATH_UTF16 = 1023
const WINDOWS_UNSAFE_CHARS = /[\\:*?"<>|]/

export function splitNameAndExtension(
  name: string,
  directory: boolean,
  keepExtension: boolean,
): { readonly stem: string; readonly ext: string } {
  if (directory || !keepExtension) {
    return { stem: name, ext: '' }
  }
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) {
    return { stem: name, ext: '' }
  }
  return {
    stem: name.slice(0, dot),
    ext: name.slice(dot),
  }
}

export function sortRenameEntries(
  entries: readonly BatchRenameSourceEntry[],
  order: RenameSortOrder,
): BatchRenameSourceEntry[] {
  const list = [...entries]
  list.sort((left, right) => {
    switch (order) {
      case 'nameAsc':
        return left.name.localeCompare(right.name, 'zh-CN', { numeric: true })
      case 'nameDesc':
        return right.name.localeCompare(left.name, 'zh-CN', { numeric: true })
      case 'modifiedAsc': {
        const a = left.modified ?? Number.MAX_SAFE_INTEGER
        const b = right.modified ?? Number.MAX_SAFE_INTEGER
        return a - b || left.name.localeCompare(right.name, 'zh-CN', { numeric: true })
      }
      case 'modifiedDesc': {
        const a = left.modified ?? -1
        const b = right.modified ?? -1
        return b - a || left.name.localeCompare(right.name, 'zh-CN', { numeric: true })
      }
      case 'sizeDesc':
        return right.size - left.size || left.name.localeCompare(right.name, 'zh-CN', { numeric: true })
      case 'sizeAsc':
        return left.size - right.size || left.name.localeCompare(right.name, 'zh-CN', { numeric: true })
    }
  })
  return list
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function compileSearchMatcher(rules: BatchRenameRules): {
  readonly regex: RegExp | null
  readonly error: string | null
} {
  if (!rules.find) {
    return { regex: null, error: null }
  }
  const flags = `${rules.replaceAll ? 'g' : ''}${rules.caseSensitive ? '' : 'i'}u`
  if (rules.useRegex) {
    try {
      return { regex: new RegExp(rules.find, flags), error: null }
    } catch (err) {
      const detail = err instanceof Error ? err.message : '无效的正则表达式'
      return { regex: null, error: detail }
    }
  }
  return { regex: new RegExp(escapeRegExp(rules.find), flags), error: null }
}

function validateRemoteName(name: string, parentPath: string): string | null {
  if (!name) return '新名称不能为空'
  if (name === '.' || name === '..') return '名称不能为 . 或 ..'
  if (name.includes('/') || name.includes('\0')) return '名称不能包含 / 或空字符'
  if (name.length > MAX_REMOTE_NAME_UTF16) return '名称长度超过 255 个字符上限'
  const joinedLength = parentPath === '/'
    ? 1 + name.length
    : parentPath.length + 1 + name.length
  if (joinedLength > MAX_REMOTE_PATH_UTF16) return '完整路径超过 1023 个字符上限'
  return null
}

function windowsNameWarning(name: string): string {
  if (!name) return ''
  if (WINDOWS_UNSAFE_CHARS.test(name)) {
    return '包含 Windows 不支持字符（\\ : * ? " < > |），下载时会自动替换'
  }
  if (name.endsWith('.') || name.endsWith(' ')) {
    return '以空格或英文句点结尾在 Windows 下载时可能被调整'
  }
  return ''
}

export function protectedReasonLabel(reason: BatchRenameProtectedReason): string {
  return reason === 'vault'
    ? '保险箱目录或相关路径受保护，不可重命名'
    : '分卷上传包文件受保护，不可重命名'
}

export function computeBatchRenamePreview({
  allEntries,
  visibleEntries,
  selectedPaths,
  parentPath,
  rules,
}: {
  readonly allEntries: readonly BatchRenameSourceEntry[]
  readonly visibleEntries: readonly BatchRenameSourceEntry[]
  readonly selectedPaths: ReadonlySet<string>
  readonly parentPath: string
  readonly rules: BatchRenameRules
}): BatchRenamePreviewSummary {
  const { regex, error: regexError } = compileSearchMatcher(rules)
  const digits = Math.max(1, Math.min(8, Math.trunc(rules.numberingDigits || 1)))
  const start = Number.isFinite(rules.numberingStart) ? Math.trunc(rules.numberingStart) : 1
  const step = Number.isFinite(rules.numberingStep) ? Math.trunc(rules.numberingStep) : 1

  let seqIndex = 0
  const drafts = visibleEntries.map((entry) => {
    const selected = selectedPaths.has(entry.path)
    if (!selected || entry.protectedReason !== null) {
      return {
        entry,
        selected,
        candidate: entry.name,
        invalidReason: null as string | null,
      }
    }

    const { stem, ext } = splitNameAndExtension(entry.name, entry.directory, rules.keepExtension)
    let nextStem = stem
    if (regex) {
      nextStem = rules.useRegex
        ? nextStem.replace(regex, rules.replace)
        : nextStem.replace(regex, () => rules.replace)
    }

    if (rules.numberingEnabled) {
      const seqValue = start + seqIndex * step
      seqIndex += 1
      const sign = seqValue < 0 ? '-' : ''
      const formattedSeq = `${sign}${String(Math.abs(seqValue)).padStart(digits, '0')}`
      const sep = rules.numberingSeparator
      if (rules.numberingPosition === 'replace') {
        nextStem = `${rules.prefix}${formattedSeq}${rules.suffix}`
      } else if (rules.numberingPosition === 'prepend') {
        nextStem = `${rules.prefix}${formattedSeq}${sep}${nextStem}${rules.suffix}`
      } else {
        nextStem = `${rules.prefix}${nextStem}${rules.suffix}${sep}${formattedSeq}`
      }
    } else {
      nextStem = `${rules.prefix}${nextStem}${rules.suffix}`
    }

    const candidate = `${nextStem}${ext}`
    const invalidReason = regexError
      ? '正则表达式无效'
      : validateRemoteName(candidate, parentPath)

    return {
      entry,
      selected,
      candidate,
      invalidReason,
    }
  })

  // Track which paths in the entire directory are actively changing name.
  const activeChangingSources = new Set<string>()
  const activeTargetCounts = new Map<string, number>()

  for (const draft of drafts) {
    if (!draft.selected || draft.entry.protectedReason !== null || draft.invalidReason !== null) {
      continue
    }
    if (draft.candidate !== draft.entry.name) {
      activeChangingSources.add(draft.entry.name.toLowerCase())
      const targetKey = draft.candidate.toLowerCase()
      activeTargetCounts.set(targetKey, (activeTargetCounts.get(targetKey) ?? 0) + 1)
    }
  }

  // Siblings that remain at their old names occupy those names case-insensitively.
  const stationarySiblingLowers = new Set<string>()
  for (const entry of allEntries) {
    const lower = entry.name.toLowerCase()
    if (!activeChangingSources.has(lower)) {
      stationarySiblingLowers.add(lower)
    }
  }

  let selectedCount = 0
  let changedCount = 0
  let unchangedCount = 0
  let conflictCount = 0
  let invalidCount = 0
  let protectedSelectedCount = 0

  const rows: BatchRenamePreviewRow[] = drafts.map((draft) => {
    const { entry, selected, candidate, invalidReason } = draft
    if (selected) {
      selectedCount += 1
    }

    if (entry.protectedReason !== null) {
      if (selected) protectedSelectedCount += 1
      return {
        entry,
        selected,
        newName: entry.name,
        status: 'protected',
        reason: protectedReasonLabel(entry.protectedReason),
        windowsWarning: '',
        changed: false,
      }
    }

    if (!selected) {
      return {
        entry,
        selected: false,
        newName: entry.name,
        status: 'unchanged',
        reason: '',
        windowsWarning: '',
        changed: false,
      }
    }

    if (invalidReason !== null) {
      invalidCount += 1
      return {
        entry,
        selected: true,
        newName: candidate,
        status: 'invalid',
        reason: invalidReason,
        windowsWarning: '',
        changed: candidate !== entry.name,
      }
    }

    if (candidate === entry.name) {
      unchangedCount += 1
      return {
        entry,
        selected: true,
        newName: candidate,
        status: 'unchanged',
        reason: '',
        windowsWarning: '',
        changed: false,
      }
    }

    const targetKey = candidate.toLowerCase()
    const duplicateTarget = (activeTargetCounts.get(targetKey) ?? 0) > 1
    const collidesWithStationary = stationarySiblingLowers.has(targetKey)
    if (duplicateTarget || collidesWithStationary) {
      conflictCount += 1
      return {
        entry,
        selected: true,
        newName: candidate,
        status: 'conflict',
        reason: duplicateTarget
          ? '多个项目生成了相同的新名称'
          : '与当前目录中未更改的同名项目冲突',
        windowsWarning: '',
        changed: true,
      }
    }

    changedCount += 1
    return {
      entry,
      selected: true,
      newName: candidate,
      status: 'renamed',
      reason: '',
      windowsWarning: windowsNameWarning(candidate),
      changed: true,
    }
  })

  const canSubmit = !regexError
    && changedCount > 0
    && conflictCount === 0
    && invalidCount === 0

  return {
    rows,
    regexError,
    selectedCount,
    changedCount,
    unchangedCount,
    conflictCount,
    invalidCount,
    protectedSelectedCount,
    canSubmit,
  }
}
