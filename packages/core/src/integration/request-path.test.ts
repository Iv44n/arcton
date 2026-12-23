import { expect, test } from 'bun:test'
import type { RuntimeAdapter } from '@arcton/contracts'
import { Arcton } from '../index.ts'

function createAdapter() {
  let fetchHandler: ((r: Request) => Response | Promise<Response>) | undefined
  const stops: Array<boolean | undefined> = []
  const adapter = {
    name: 'test',
    version: '0.0.0',
    capabilities: { websocket: false },
    serve(options: { fetch: typeof fetchHandler }) {
      fetchHandler = options.fetch
      return {
        port: 1234,
        url: 'http://localhost:1234',
        stop(close?: boolean) {
          stops.push(close)
        }
      }
    }
  } as unknown as RuntimeAdapter
  return { adapter, stops, fetch: (r: Request) => fetchHandler!(r) }
}

test('fetch returns a Response synchronously for a synchronous handler', () => {
  const { adapter, fetch } = createAdapter()
  const app = Arcton()
  app.get('/', () => ({ ok: true }))
  app.listen({ port: 0, adapter, gracefulShutdown: false })
  expect(fetch(new Request('http://localhost/'))).toBeInstanceOf(Response)
  expect(fetch(new Request('http://localhost/missing'))).toBeInstanceOf(
    Response
  )
})

test('fetch returns a promise for a handler that waits, and a thrown error rejects', async () => {
  const { adapter, fetch } = createAdapter()
  const app = Arcton()
  app.get('/async', async () => {
    await Bun.sleep(0)
    return { ok: true }
  })
  app.get('/boom', () => {
    throw new Error('boom')
  })
  app.listen({ port: 0, adapter, gracefulShutdown: false })
  const pending = fetch(new Request('http://localhost/async'))
  expect(pending).toBeInstanceOf(Promise)
  expect((await pending).status).toBe(200)
  let result: unknown
  expect(() => {
    result = fetch(new Request('http://localhost/boom'))
  }).not.toThrow()
  await expect(result).rejects.toThrow('boom')
})

test('a bodiless request never reads request.headers', async () => {
  const { adapter, fetch } = createAdapter()
  const app = Arcton()
  app.get('/', () => 'hi')
  app.listen({ port: 0, adapter, gracefulShutdown: false })
  const request = new Request('http://localhost/')
  const guarded = new Proxy(request, {
    get(target, prop) {
      if (prop === 'headers') throw new Error('headers read')
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
  expect((await fetch(guarded)).status).toBe(200)
})

test('a body with a Content-Length is validated without reading request.body', async () => {
  const { adapter, fetch } = createAdapter()
  const app = Arcton()
  app.post('/', async ctx => ctx.request.json())
  app.listen({ port: 0, adapter, gracefulShutdown: false })
  const request = new Request('http://localhost/', {
    method: 'POST',
    headers: { 'content-length': '8' },
    body: '{"a": 1}'
  })
  const guarded = new Proxy(request, {
    get(target, prop) {
      if (prop === 'body') throw new Error('body read')
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
  const response = await fetch(guarded)
  expect(await response.json()).toEqual({ a: 1 })
})

test('query is read lazily from the raw URL and ignores the fragment', async () => {
  const { adapter, fetch } = createAdapter()
  const app = Arcton()
  app.get('/q', ctx => ctx.query)
  app.listen({ port: 0, adapter, gracefulShutdown: false })
  const res = await fetch(new Request('http://localhost/q?a=1&b=2#x?c=3'))
  expect(await res.json()).toEqual({ a: '1', b: '2' })
})

test('await using stops the server at the end of the block', async () => {
  const { adapter, stops } = createAdapter()
  const app = Arcton()
  {
    await using server = app.listen({
      port: 0,
      adapter,
      gracefulShutdown: false
    })
    expect(server.port).toBe(1234)
    expect(stops).toEqual([])
  }
  expect(stops.length).toBe(1)
})

test('await using also untracks the server from the shutdown coordinator', async () => {
  // The coordinator is process-global and latches after one signal, so this
  // runs in a subprocess: after the block a SIGTERM must not stop it again.
  const script = `
    import { Arcton } from ${JSON.stringify(import.meta.dir + '/../index')}
    let stops = 0
    const adapter = {
      name: 't', version: '0', capabilities: { websocket: false },
      serve: () => ({ port: 1, url: 'u', stop() { stops++ } })
    }
    {
      await using server = Arcton().listen({ port: 0, adapter })
    }
    process.on('exit', () => console.log('stops=' + stops))
    process.kill(process.pid, 'SIGTERM')
    setTimeout(() => {}, 200)
  `
  const proc = Bun.spawn(['bun', '-e', script], {
    stdout: 'pipe',
    stderr: 'pipe'
  })
  const out = await new Response(proc.stdout).text()
  await proc.exited
  expect(out).toContain('stops=1')
})
