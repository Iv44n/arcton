import { expect, test } from 'bun:test'
import type { RuntimeAdapter } from '@arcton/contracts'
import { Arcton } from '../index'
import { parseQuery, pathnameOf, queryOf } from '../router/match'

const URLS = [
  'http://localhost/',
  'http://localhost',
  'http://localhost:3000/users/42',
  'http://localhost/users/42/',
  'http://localhost/a/b?x=1&y=two',
  'http://localhost/a?x=1&x=2&x=3',
  'http://localhost/a?',
  'http://localhost/a?#frag',
  'http://localhost/a#frag',
  'http://localhost/a#frag?x=1',
  'http://localhost/a?x=1#frag?y=2',
  'http://localhost/?x=1',
  'http://localhost?x=1',
  'http://[::1]:8080/v6/path?k=v',
  'http://[::1]/',
  'https://example.com/files/a%2Fb/c%20d',
  'http://localhost/caf%C3%A9?q=%C3%A9&r=a+b&s=%20',
  'http://localhost/a//b///c',
  'http://user:pw@localhost/p?x=1',
  'http://localhost/a?x=1&&y=&=z&w',
  'http://localhost/p??a=1',
  'http://localhost/p???a=1',
  'http://localhost/p?=x',
  'http://localhost/p?&&a=1&',
  'http://localhost/p?a=1?b=2',
  'http://localhost/p?a=b+c&d=e%20f&g=%2B',
  'http://localhost/p?#frag'
]

test('pathnameOf/queryOf match the WHATWG URL parse', () => {
  for (const u of URLS) {
    const parsed = new URL(u)
    expect(pathnameOf(u)).toBe(parsed.pathname)
    expect(parseQuery(queryOf(u))).toEqual(
      Object.fromEntries(parsed.searchParams)
    )
  }
})

test('pathnameOf falls back to URL for an unexpected shape', () => {
  expect(pathnameOf('file:/etc/hosts')).toBe(
    new URL('file:/etc/hosts').pathname
  )
})

test('pathnameOf resolves a relative url against a base instead of throwing', () => {
  expect(() => pathnameOf('/a/b?x=1')).not.toThrow()
  expect(pathnameOf('/a/b?x=1')).toBe('/a/b')
  expect(parseQuery(queryOf('/a/b?x=1'))).toEqual({ x: '1' })
})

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

test('fetch returns a promise for an async handler, and a thrown error rejects', async () => {
  const { adapter, fetch } = createAdapter()
  const app = Arcton()
  app.get('/async', async () => ({ ok: true }))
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
