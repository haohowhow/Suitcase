// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { cleanCheckEnv, formatDuration, npmInvocation, parseCheckArgs } from './check.mjs'
import { parsePortableBuildArgs, tauriBuildArgs } from './build-portable.mjs'

describe('check script helpers', () => {
  it('strips NoDefaultCurrentDirectoryInExePath case-insensitively without mutating input', () => {
    const original = {
      PATH: 'C:\\Windows',
      NoDefaultCurrentDirectoryInExePath: '1',
      NODEFAULTCURRENTDIRECTORYINEXEPATH: '1',
      KEEP_ME: 'yes',
    }
    const cleaned = cleanCheckEnv(original)
    expect(cleaned).toEqual({ PATH: 'C:\\Windows', KEEP_ME: 'yes' })
    expect(original.NoDefaultCurrentDirectoryInExePath).toBe('1')
  })

  it('prefers npm_execpath and falls back to cmd.exe on Windows', () => {
    expect(
      npmInvocation(['run', 'lint'], { npm_execpath: 'C:\\node\\npm-cli.js' }, 'win32'),
    ).toEqual({
      command: process.execPath,
      args: ['C:\\node\\npm-cli.js', 'run', 'lint'],
    })
    expect(npmInvocation(['run', 'lint'], {}, 'win32')).toEqual({
      command: 'cmd.exe',
      args: ['/d', '/s', '/c', 'npm', 'run', 'lint'],
    })
    expect(npmInvocation(['run', 'lint'], {}, 'linux')).toEqual({
      command: 'npm',
      args: ['run', 'lint'],
    })
  })

  it('parses check CLI modes and rejects invalid combinations', () => {
    expect(parseCheckArgs([])).toEqual({ mode: 'full' })
    expect(parseCheckArgs(['--rust-only'])).toEqual({ mode: 'rust-only' })
    expect(parseCheckArgs(['--frontend-only'])).toEqual({ mode: 'frontend-only' })
    expect(() => parseCheckArgs(['--rust-only', '--frontend-only'])).toThrow('Cannot combine')
    expect(() => parseCheckArgs(['--unknown'])).toThrow('Usage:')
  })

  it('formats durations concisely', () => {
    expect(formatDuration(1234)).toBe('1.2s')
    expect(formatDuration(65_000)).toBe('1m 05s')
  })
})

describe('portable build script helpers', () => {
  it('parses portable build flags and enables skipFrontend when --with-check is passed', () => {
    expect(parsePortableBuildArgs([])).toEqual({ withCheck: false, skipFrontend: false })
    expect(parsePortableBuildArgs(['--skip-frontend'])).toEqual({
      withCheck: false,
      skipFrontend: true,
    })
    expect(parsePortableBuildArgs(['--with-check'])).toEqual({
      withCheck: true,
      skipFrontend: true,
    })
    expect(() => parsePortableBuildArgs(['--bad'])).toThrow('Usage:')
  })

  it('adds a null beforeBuildCommand config override only when skipping frontend build', () => {
    expect(tauriBuildArgs(false)).toEqual(['build', '--no-bundle'])
    expect(tauriBuildArgs(true)).toEqual([
      'build',
      '--no-bundle',
      '--config',
      '{"build":{"beforeBuildCommand":null}}',
    ])
  })
})
