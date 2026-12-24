import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The other tests run the adapter on Bun's node:http, which binds at once and
// has its own `ws`. These need the real Node.
let dir: string
let proc: ReturnType<typeof Bun.spawn>
let firstLine: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'arcton-node-e2e-'))
  const built = await Bun.build({
    entrypoints: [`${import.meta.dir}/__fixtures__/node-server.ts`],
    target: 'node',
    outdir: dir,
    naming: 'server.mjs'
  })
  expect(built.success).toBe(true)

  proc = Bun.spawn(['node', join(dir, 'server.mjs')], {
    stdout: 'pipe',
    stderr: 'inherit'
  })
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let out = ''
  while (!out.includes('\n')) {
    const { value, done } = await reader.read()
    if (done) throw new Error(`the server exited early: ${out}`)
    out += decoder.decode(value, { stream: true })
  }
  firstLine = out.split('\n')[0]!
})

afterAll(async () => {
  proc?.kill()
  await proc?.exited
  await rm(dir, { recursive: true, force: true })
})

test('Node: port 0 with a hostname is known as soon as serve() returns', async () => {
  const [runtime, port, url] = firstLine.split(' ')
  expect(runtime).toBe('node')
  expect(Number(port)).toBeGreaterThan(0)
  expect(url).toBe(`http://127.0.0.1:${port}/`)
  expect(await (await fetch(url!)).text()).toBe('ok')
})

test('Node: drain() runs once a backpressured socket can take more', async () => {
  const url = new URL('/drain', firstLine.split(' ')[2])
  const ws = new WebSocket(url.href.replace('http', 'ws'))
  const drained = new Promise<string>((resolve, reject) => {
    ws.onerror = () => reject(new Error('socket error'))
    ws.onmessage = event => {
      if (typeof event.data === 'string') resolve(event.data)
    }
  })
  expect(await drained).toBe('drained')
  ws.close()
})

test('idleTimeout closes a request that stays quiet, and no other', async () => {
  const url = firstLine.split(' ')[2]!
  expect(await (await fetch(url)).text()).toBe('ok')

  const slow = await fetch(new URL('/slow', url)).catch(() => 'closed')
  expect(slow).toBe('closed')
})
