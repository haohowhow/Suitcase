import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cargoManifestPath = 'src-tauri/Cargo.toml'

export function cleanCheckEnv(env = process.env) {
  const cleaned = {}
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === 'nodefaultcurrentdirectoryinexepath') continue
    if (value !== undefined) cleaned[key] = value
  }
  return cleaned
}

export function npmInvocation(args, env = process.env, platform = process.platform) {
  if (env.npm_execpath) {
    return { command: process.execPath, args: [env.npm_execpath, ...args] }
  }
  if (platform === 'win32') {
    return { command: 'cmd.exe', args: ['/d', '/s', '/c', 'npm', ...args] }
  }
  return { command: 'npm', args }
}

export function parseCheckArgs(argv) {
  let mode = 'full'
  for (const arg of argv) {
    if (arg === '--rust-only') {
      if (mode !== 'full' && mode !== 'rust-only') {
        throw new Error('Cannot combine --rust-only and --frontend-only.')
      }
      mode = 'rust-only'
    } else if (arg === '--frontend-only') {
      if (mode !== 'full' && mode !== 'frontend-only') {
        throw new Error('Cannot combine --rust-only and --frontend-only.')
      }
      mode = 'frontend-only'
    } else {
      throw new Error('Usage: node scripts/check.mjs [--rust-only | --frontend-only]')
    }
  }
  return { mode }
}

export function formatDuration(ms) {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

function runCommand(name, command, args, { env, stream = false }) {
  const startedAt = Date.now()
  console.log(`[start] ${name}`)

  return new Promise((resolveTask) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      env,
      stdio: stream ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const chunks = []
    if (!stream) {
      child.stdout?.on('data', (chunk) => chunks.push(chunk))
      child.stderr?.on('data', (chunk) => chunks.push(chunk))
    }

    child.on('error', (error) => {
      const durationMs = Date.now() - startedAt
      console.error(`[fail]  ${name} (${formatDuration(durationMs)})`)
      resolveTask({
        name,
        ok: false,
        durationMs,
        output: error.message,
      })
    })

    child.on('close', (code) => {
      const durationMs = Date.now() - startedAt
      const ok = code === 0
      const label = ok ? '[ok]   ' : '[fail] '
      ;(ok ? console.log : console.error)(`${label} ${name} (${formatDuration(durationMs)})`)
      resolveTask({
        name,
        ok,
        durationMs,
        output: Buffer.concat(chunks).toString('utf8').trim(),
      })
    })
  })
}

export async function runChecks({ mode = 'full', env = cleanCheckEnv() } = {}) {
  const startedAt = Date.now()
  const runNpm = (name, scriptArgs, stream = false) => {
    const { command, args } = npmInvocation(scriptArgs, env)
    return runCommand(name, command, args, { env, stream })
  }
  const runCargo = (name, cargoArgs, stream = false) =>
    runCommand(name, 'cargo', cargoArgs, { env, stream })

  const fmtArgs = ['fmt', '--manifest-path', cargoManifestPath, '--all', '--', '--check']
  const clippyArgs = [
    'clippy',
    '--manifest-path',
    cargoManifestPath,
    '--workspace',
    '--all-targets',
    '--',
    '-D',
    'warnings',
  ]
  const testArgs = ['test', '--manifest-path', cargoManifestPath, '--workspace']

  const results = []

  if (mode === 'rust-only') {
    const fmt = await runCargo('rust:fmt', fmtArgs, true)
    results.push(fmt)
    if (fmt.ok) {
      const clippy = await runCargo('rust:clippy', clippyArgs, true)
      results.push(clippy)
      if (clippy.ok) {
        results.push(await runCargo('rust:test', testArgs, true))
      }
    }
  } else if (mode === 'frontend-only') {
    const settled = await Promise.all([
      runNpm('frontend:lint', ['run', 'lint']),
      runNpm('frontend:test', ['run', 'test']),
      runNpm('frontend:build', ['run', 'build']),
    ])
    results.push(...settled)
  } else {
    // Stage 1: run frontend production build and rustfmt first (fail fast on
    // TypeScript/format errors and leave `dist/` completely stable before
    // `tauri-build` runs).
    const [buildResult, fmtResult] = await Promise.all([
      runNpm('frontend:build', ['run', 'build']),
      runCargo('rust:fmt', fmtArgs),
    ])
    results.push(buildResult, fmtResult)

    // Stage 2: overlap frontend lint/vitest with Rust clippy/test.
    if (buildResult.ok && fmtResult.ok) {
      const lintPromise = runNpm('frontend:lint', ['run', 'lint'])
      const testPromise = runNpm('frontend:test', ['run', 'test'])
      const rustChainPromise = (async () => {
        const chain = []
        const clippyResult = await runCargo('rust:clippy', clippyArgs)
        chain.push(clippyResult)
        if (clippyResult.ok) {
          chain.push(await runCargo('rust:test', testArgs))
        }
        return chain
      })()

      const [lintResult, testResult, rustChain] = await Promise.all([
        lintPromise,
        testPromise,
        rustChainPromise,
      ])
      results.push(lintResult, testResult, ...rustChain)
    }
  }

  const failures = results.filter((result) => !result.ok)
  for (const failure of failures) {
    if (failure.output) {
      console.error(`\n--- ${failure.name} output ---\n${failure.output}`)
    }
  }

  const totalDuration = formatDuration(Date.now() - startedAt)
  if (failures.length > 0) {
    throw new Error(
      `Checks failed (${failures.map((item) => item.name).join(', ')}) after ${totalDuration}.`,
    )
  }
  console.log(`All checks passed in ${totalDuration}.`)
  return results
}

async function main() {
  const { mode } = parseCheckArgs(process.argv.slice(2))
  await runChecks({ mode })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Check failed.')
    process.exitCode = 1
  })
}
