import { describe, expect, it } from 'vitest'
import type { BatchRenameSourceEntry } from '../../types/fileTools'
import {
  computeBatchRenamePreview,
  DEFAULT_BATCH_RENAME_RULES,
  sortRenameEntries,
  splitNameAndExtension,
} from './batchRenameEngine'

function makeEntry(name: string, overrides: Partial<BatchRenameSourceEntry> = {}): BatchRenameSourceEntry {
  return {
    name,
    path: `/Photos/${name}`,
    directory: false,
    size: 1024,
    modified: 1_700_000_000_000,
    contentType: 'image/jpeg',
    protectedReason: null,
    ...overrides,
  }
}

describe('batchRenameEngine', () => {
  it('preserves file extensions when enabled and keeps dotfiles intact', () => {
    expect(splitNameAndExtension('vacation.jpg', false, true)).toEqual({ stem: 'vacation', ext: '.jpg' })
    expect(splitNameAndExtension('archive.tar.gz', false, true)).toEqual({ stem: 'archive.tar', ext: '.gz' })
    expect(splitNameAndExtension('.gitignore', false, true)).toEqual({ stem: '.gitignore', ext: '' })
    expect(splitNameAndExtension('Folder.v1', true, true)).toEqual({ stem: 'Folder.v1', ext: '' })
    expect(splitNameAndExtension('vacation.jpg', false, false)).toEqual({ stem: 'vacation.jpg', ext: '' })
  })

  it('applies find/replace, regex, prefix/suffix, and sequential numbering cleanly', () => {
    const entries = [
      makeEntry('IMG_10.jpg'),
      makeEntry('IMG_2.jpg'),
      makeEntry('notes.txt'),
    ]
    const sorted = sortRenameEntries(entries, 'nameAsc')
    expect(sorted.map((item) => item.name)).toEqual(['IMG_2.jpg', 'IMG_10.jpg', 'notes.txt'])

    const selected = new Set([sorted[0].path, sorted[1].path])
    const summary = computeBatchRenamePreview({
      allEntries: entries,
      visibleEntries: sorted,
      selectedPaths: selected,
      parentPath: '/Photos',
      rules: {
        ...DEFAULT_BATCH_RENAME_RULES,
        find: '^IMG_(\\d+)$',
        replace: 'Shot_$1',
        useRegex: true,
        prefix: '2026_',
        suffix: '_hd',
        numberingEnabled: true,
        numberingPosition: 'append',
        numberingStart: 1,
        numberingStep: 1,
        numberingDigits: 3,
        numberingSeparator: '-',
      },
    })

    expect(summary.regexError).toBeNull()
    expect(summary.changedCount).toBe(2)
    expect(summary.canSubmit).toBe(true)
    expect(summary.rows[0].newName).toBe('2026_Shot_2_hd-001.jpg')
    expect(summary.rows[1].newName).toBe('2026_Shot_10_hd-002.jpg')
    expect(summary.rows[2].selected).toBe(false)
    expect(summary.rows[2].newName).toBe('notes.txt')
  })

  it('treats literal $1 in non-regex replace as literal characters', () => {
    const entries = [makeEntry('sample.txt')]
    const summary = computeBatchRenamePreview({
      allEntries: entries,
      visibleEntries: entries,
      selectedPaths: new Set([entries[0].path]),
      parentPath: '/Photos',
      rules: {
        ...DEFAULT_BATCH_RENAME_RULES,
        find: 'sample',
        replace: '$1_literal',
        useRegex: false,
      },
    })
    expect(summary.rows[0].newName).toBe('$1_literal.txt')
  })

  it('detects collisions across the full directory including hidden/unselected siblings and allows swaps/case-only', () => {
    const hiddenSibling = makeEntry('taken.jpg')
    const fileA = makeEntry('a.jpg')
    const fileB = makeEntry('b.jpg')
    const fileC = makeEntry('IMG.PNG')
    const allEntries = [hiddenSibling, fileA, fileB, fileC]

    // 1. Target matches unselected/filtered-out sibling -> blocked as conflict.
    const hiddenCollision = computeBatchRenamePreview({
      allEntries,
      visibleEntries: [fileA],
      selectedPaths: new Set([fileA.path]),
      parentPath: '/Photos',
      rules: {
        ...DEFAULT_BATCH_RENAME_RULES,
        find: 'a',
        replace: 'TAKEN',
      },
    })
    expect(hiddenCollision.conflictCount).toBe(1)
    expect(hiddenCollision.rows[0].status).toBe('conflict')
    expect(hiddenCollision.canSubmit).toBe(false)

    // 2. Two selected files swap or rename to each other (A->B, B->C) or case-only (IMG.PNG->img.png) -> allowed.
    const validChainAndCase = computeBatchRenamePreview({
      allEntries: [fileA, fileB, fileC],
      visibleEntries: [fileA, fileB, fileC],
      selectedPaths: new Set([fileA.path, fileB.path, fileC.path]),
      parentPath: '/Photos',
      rules: {
        ...DEFAULT_BATCH_RENAME_RULES,
        useRegex: true,
        find: '^(a|b|IMG)$',
        replace: 'x',
      },
    })
    // All 3 become x.jpg / x.jpg / x.PNG -> first two collide case-insensitively!
    expect(validChainAndCase.conflictCount).toBe(2)

    const caseOnly = computeBatchRenamePreview({
      allEntries: [fileC],
      visibleEntries: [fileC],
      selectedPaths: new Set([fileC.path]),
      parentPath: '/Photos',
      rules: {
        ...DEFAULT_BATCH_RENAME_RULES,
        keepExtension: false,
        find: 'IMG.PNG',
        replace: 'img.png',
        caseSensitive: true,
      },
    })
    expect(caseOnly.changedCount).toBe(1)
    expect(caseOnly.conflictCount).toBe(0)
    expect(caseOnly.canSubmit).toBe(true)
  })

  it('flags invalid regex and invalid remote names', () => {
    const entries = [makeEntry('file.txt')]
    const badRegex = computeBatchRenamePreview({
      allEntries: entries,
      visibleEntries: entries,
      selectedPaths: new Set([entries[0].path]),
      parentPath: '/Photos',
      rules: {
        ...DEFAULT_BATCH_RENAME_RULES,
        useRegex: true,
        find: '[unclosed',
      },
    })
    expect(badRegex.regexError).not.toBeNull()
    expect(badRegex.canSubmit).toBe(false)

    const slashName = computeBatchRenamePreview({
      allEntries: entries,
      visibleEntries: entries,
      selectedPaths: new Set([entries[0].path]),
      parentPath: '/Photos',
      rules: {
        ...DEFAULT_BATCH_RENAME_RULES,
        prefix: 'bad/',
      },
    })
    expect(slashName.invalidCount).toBe(1)
    expect(slashName.rows[0].status).toBe('invalid')
    expect(slashName.canSubmit).toBe(false)
  })
})
