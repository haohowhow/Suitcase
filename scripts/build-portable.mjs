import { spawn } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { cleanCheckEnv, formatDuration, runChecks } from './check.mjs'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tauriCliPath = join(projectRoot, 'node_modules/@tauri-apps/cli/tauri.js')
const packagePortablePath = join(projectRoot, 'scripts/package-portable.mjs')

export function parsePortableBuildArgs(argv) {
  let skipFrontend = false
  let withCheck = false
  for (const arg of argv) {
    if (arg === '--skip-frontend') {
      skipFrontend = true
    } else if (arg === '--with-check') {
      withCheck = true
    } else {
      throw new Error('Usage: node scripts/build-portable.mjs [--skip-frontend] [--with-check]')
    }
  }
  return {
    withCheck,
    skipFrontend: skipFrontend || withCheck,
  }
}

export function tauriBuildArgs(skipFrontend) {
  const args = ['build', '--no-bundle']
  if (skipFrontend) {
    args.push('--config', JSON.stringify({ build: { beforeBuildCommand: null } }))
  }
  return args
}

function runNodeScript(scriptPath, args, env) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: projectRoot,
      env,
      stdio: 'inherit',
      windowsHide: true,
    })
    child.on('error', rejectRun)
    child.on('close', (code) => {
      if (code === 0) {
        resolveRun()
      } else {
        rejectRun(new Error(`Command exited with code ${code ?? 1}: ${scriptPath}`))
      }
    })
  })
}

async function assertFrontendDistReady() {
  const indexPath = join(projectRoot, 'dist/index.html')
  let stat
  try {
    stat = await lstat(indexPath)
  } catch {
    throw new Error(
      'Cannot use --skip-frontend before building frontend assets (dist/index.html is missing). Run npm run build first.',
    )
  }
  if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) {
    throw new Error('dist/index.html must be a non-empty regular file.')
  }
}

async function main() {
  const startedAt = Date.now()
  const { withCheck, skipFrontend } = parsePortableBuildArgs(process.argv.slice(2))
  const env = cleanCheckEnv()

  if (withCheck) {
    await runChecks({ mode: 'full', env })
  }

  if (skipFrontend) {
    await assertFrontendDistReady()
    console.log('[start] tauri:build (reusing dist/)')
  } else {
    console.log('[start] tauri:build')
  }

  const buildStartedAt = Date.now()
  await runNodeScript(tauriCliPath, tauriBuildArgs(skipFrontend), env)
  console.log(`[ok]    tauri:build (${formatDuration(Date.now() - buildStartedAt)})`)

  const packageStartedAt = Date.now()
  console.log('[start] package:portable')
  await runNodeScript(packagePortablePath, [], env)
  console.log(`[ok]    package:portable (${formatDuration(Date.now() - packageStartedAt)})`)

  console.log(`Portable build completed in ${formatDuration(Date.now() - startedAt)}.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Portable build failed.')
    process.exitCode = 1
  })
}
