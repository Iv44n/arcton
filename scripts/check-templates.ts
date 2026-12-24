#!/usr/bin/env bun
/**
 * Creates a project from each template with the CLI, installs it, builds it
 * and runs its scripts, against this repository's packages instead of the
 * published ones. Needs `bun run build` first, network, node, npm and pnpm.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dir, '..')
const PACKAGES = {
  '@arcton/contracts': 'packages/contracts',
  '@arcton/adapter-bun': 'packages/adapters/bun',
  '@arcton/adapter-node': 'packages/adapters/node',
  '@arcton/core': 'packages/core'
}
const PROJECTS = [
  { runtime: 'bun', pm: 'bun', scripts: ['dev', 'start'] },
  { runtime: 'node', pm: 'npm', scripts: ['dev', 'start'] },
  { runtime: 'node', pm: 'pnpm', scripts: ['dev', 'start'] }
]
const BOOT_TIMEOUT_MS = 20_000

const root = await mkdtemp(join(tmpdir(), 'arcton-templates-'))

async function exec(cmd: string[], cwd: string): Promise<string> {
  const proc = Bun.spawn(cmd, {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe'
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ])
  if (code !== 0) {
    throw new Error(`${cmd.join(' ')} exited with ${code}\n${out}${err}`)
  }
  return out
}

async function pack(): Promise<Record<string, string>> {
  const tarballs: Record<string, string> = {}
  for (const [name, dir] of Object.entries(PACKAGES)) {
    const out = await exec(
      ['bun', 'pm', 'pack', '--destination', root, '--quiet'],
      join(REPO, dir)
    )
    tarballs[name] = `file:${out.trim().split('\n').at(-1)}`
  }
  return tarballs
}

// Overrides too: the packages depend on each other's exact version, which may
// not be on npm yet.
async function useTarballs(
  dir: string,
  pm: string,
  tarballs: Record<string, string>
): Promise<void> {
  const file = Bun.file(join(dir, 'package.json'))
  const pkg = await file.json()
  for (const name of Object.keys(pkg.dependencies)) {
    pkg.dependencies[name] = tarballs[name] ?? pkg.dependencies[name]
  }
  if (pm === 'pnpm') {
    const workspace = Bun.file(join(dir, 'pnpm-workspace.yaml'))
    const overrides = Object.entries(tarballs)
      .map(([name, path]) => `  '${name}': '${path}'\n`)
      .join('')
    await workspace.write(`${await workspace.text()}overrides:\n${overrides}`)
  } else {
    pkg.overrides = tarballs
  }
  await file.write(JSON.stringify(pkg, null, 2))
}

async function boot(dir: string, pm: string, script: string, port: number) {
  const proc = Bun.spawn([pm, 'run', script], {
    cwd: dir,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true
  })
  try {
    const deadline = Date.now() + BOOT_TIMEOUT_MS
    while (Date.now() < deadline && proc.exitCode === null) {
      const body = await fetch(`http://localhost:${port}/`)
        .then(res => res.text())
        .catch(() => undefined)
      if (body === 'Hello, Arcton!') return
      if (body !== undefined) throw new Error(`${script} answered: ${body}`)
      await Bun.sleep(100)
    }
  } finally {
    // The group: the package manager runs the server as a child.
    try {
      process.kill(-proc.pid, 'SIGKILL')
    } catch {
      // Already gone.
    }
    await proc.exited
  }
  const output =
    (await new Response(proc.stdout).text()) +
    (await new Response(proc.stderr).text())
  throw new Error(`"${pm} run ${script}" never answered\n${output}`)
}

async function check(
  { runtime, pm, scripts }: (typeof PROJECTS)[number],
  port: number,
  tarballs: Record<string, string>
): Promise<void> {
  const parent = join(root, `${runtime}-${pm}`)
  const dir = join(parent, 'app')
  await mkdir(parent)
  await exec(
    [
      'node',
      join(REPO, 'packages/cli/dist/index.js'),
      ...['create', 'app', '--runtime', runtime, '--pm', pm, '--no-install']
    ],
    parent
  )
  await useTarballs(dir, pm, tarballs)

  // Each project on its own port, so they can run at the same time.
  const entry = Bun.file(join(dir, 'src/index.ts'))
  const source = await entry.text()
  const withPort = source
    .replace('app.listen()', `app.listen({ port: ${port} })`)
    .replace('app.listen({ adapter', `app.listen({ port: ${port}, adapter`)
  if (withPort === source) throw new Error('listen() not found in the template')
  await entry.write(withPort)

  await exec([pm, 'install'], dir)
  if (runtime === 'node') await exec([pm, 'run', 'build'], dir)
  for (const script of scripts) await boot(dir, pm, script, port)
  console.log(`✓ ${runtime} with ${pm}`)
}

let failed = false
try {
  const tarballs = await pack()
  const results = await Promise.allSettled(
    PROJECTS.map((project, i) => check(project, 4710 + i, tarballs))
  )
  for (const [i, result] of results.entries()) {
    if (result.status === 'fulfilled') continue
    failed = true
    const { runtime, pm } = PROJECTS[i]!
    console.error(`✗ ${runtime} with ${pm}\n${result.reason}`)
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
if (failed) process.exit(1)
