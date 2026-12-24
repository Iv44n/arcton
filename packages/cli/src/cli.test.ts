import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'arcton-cli-'))
})

afterAll(() => rm(root, { recursive: true, force: true }))

async function project(name: string, files: Record<string, string>) {
  const dir = join(root, name)
  await mkdir(dir, { recursive: true })
  for (const [file, content] of Object.entries(files)) {
    await Bun.write(join(dir, file), content)
  }
  return dir
}

async function arcton(args: string[], cwd = root) {
  const env = { ...process.env }
  delete env.npm_lifecycle_event
  const proc = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'index.ts'), ...args],
    { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }
  )
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ])
  return { out, err, code }
}

test('--help lists the commands', async () => {
  for (const args of [['--help'], ['-h'], ['help'], []]) {
    const { out, code } = await arcton(args)
    expect(out).toContain('Usage: arcton <command>')
    expect(code).toBe(0)
  }
})

test('an unknown command fails', async () => {
  const { err, code } = await arcton(['deploy'])
  expect(err).toContain('Unknown command "deploy"')
  expect(code).toBe(1)
})

test('create --help shows help instead of creating a project', async () => {
  for (const args of [['--help'], ['-h'], ['my-app', '--help']]) {
    const { out, code } = await arcton(['create', ...args])
    expect(out).toContain('arcton create [name]')
    expect(out).not.toContain('Runtime')
    expect(code).toBe(0)
  }
})

test('create rejects a name that starts with a dash', async () => {
  const { out, code } = await arcton(['create', '--template'])
  expect(out).toContain('Invalid project name "--template"')
  expect(code).toBe(1)
})

test('dev and start run the script of the project, with its arguments and exit code', async () => {
  const cwd = await project('scripts', {
    'bun.lock': '',
    'package.json': JSON.stringify({
      scripts: { dev: 'bun app.ts dev', start: 'bun app.ts start' }
    }),
    'app.ts': 'console.log(process.argv.slice(2).join()); process.exit(7)'
  })
  const dev = await arcton(['dev', '--port', '4000'], cwd)
  expect(dev.out).toContain('dev,--port,4000')
  expect(dev.code).toBe(7)
  expect((await arcton(['start'], cwd)).out).toContain('start')
})

test('dev explains what is missing', async () => {
  const empty = await project('empty', { 'package.json': '{}' })
  const missing = await arcton(['dev'], empty)
  expect(missing.err).toContain('no "dev" script')
  expect(missing.code).toBe(1)

  const outside = await arcton(['dev'])
  expect(outside.err).toContain('No package.json')
  expect(outside.code).toBe(1)
})

test('a dev script that runs arcton dev stops instead of looping', async () => {
  const cli = join(import.meta.dir, 'index.ts')
  const cwd = await project('loop', {
    'bun.lock': '',
    'package.json': JSON.stringify({ scripts: { dev: `bun ${cli} dev` } })
  })
  const { err, code } = await arcton(['dev'], cwd)
  expect(err).toContain('it runs itself')
  expect(code).toBe(1)
})
