import { expect, test } from 'bun:test'
import type {
  Context,
  RuntimeAdapter,
  RuntimeHandler,
  RuntimeRequestContext
} from '@arcton/contracts'
import { Arcton, Http } from './index'

function createTestAdapter(): {
  adapter: RuntimeAdapter
  fetch: RuntimeHandler
} {
  let captured: RuntimeHandler | undefined
  const adapter: RuntimeAdapter = {
    name: 'test',
    version: '0.0.0',
    capabilities: { websocket: true },
    serve(options) {
      captured = options.fetch
      return {
        port: options.port,
        url: new URL(`http://localhost:${options.port}`),
        stop() {}
      }
    }
  }
  const fetch: RuntimeHandler = (request, context) => {
    if (!captured) throw new Error('app.listen() was not called')
    return captured(request, context)
  }
  return { adapter, fetch }
}

const noopContext: RuntimeRequestContext = { upgrade: () => false }

async function call(handler: RuntimeHandler, path = '/events') {
  const res = await handler(new Request(`http://localhost${path}`), noopContext)
  if (!res) throw new Error('expected a Response, got undefined')
  return res
}

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))

type Setup = (app: ReturnType<typeof Arcton>) => ReturnType<typeof Arcton>

// Every case runs bare, and behind use() + provide(), so both the no-steps
// fast path and the pipeline are covered.
const setups: [string, Setup][] = [
  ['no steps', app => app],
  [
    'use + provide',
    app =>
      app
        .use(async (_ctx, next) => {
          await next()
        })
        .provide(() => ({ tag: 'x' })) as unknown as ReturnType<typeof Arcton>
  ]
]

function make(setup: Setup) {
  const { adapter, fetch } = createTestAdapter()
  const app = setup(Arcton())
  return { app, adapter, fetch }
}

for (const [name, setup] of setups) {
  test(`priming (${name}): header set before the first yield is sent, async generator`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.get('/events', async function* (ctx) {
      ctx.response.headers.set('Content-Type', 'text/event-stream')
      await tick()
      yield 'data: hi\n\n'
    })
    app.listen({ port: 0, adapter })
    const res = await call(fetch)
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    expect(await res.text()).toBe('data: hi\n\n')
  })

  test(`priming (${name}): header set before the first yield is sent, sync generator`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.get('/events', function* (ctx) {
      ctx.response.headers.set('Content-Type', 'text/event-stream')
      yield 'data: hi\n\n'
    })
    app.listen({ port: 0, adapter })
    const res = await call(fetch)
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    expect(await res.text()).toBe('data: hi\n\n')
  })

  test(`priming (${name}): status set before the first yield is used`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.get('/events', async function* (ctx) {
      ctx.response.status = 201
      await tick()
      yield 'created'
    })
    app.listen({ port: 0, adapter })
    const res = await call(fetch)
    expect(res.status).toBe(201)
    expect(await res.text()).toBe('created')
  })

  test(`priming (${name}): a throw before the first yield goes to onError()`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.onError(err => {
      if (err instanceof Error && err.message === 'nope')
        return { handled: true }
    })
    app.get('/events', async function* () {
      yield* [] // satisfies require-yield: this generator only throws
      await tick()
      throw new Error('nope')
    })
    app.listen({ port: 0, adapter })
    const res = await call(fetch)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ handled: true })
  })

  test(`priming (${name}): a sync generator throwing before the first yield goes to onError()`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.onError(() => ({ handled: true }))
    app.get('/events', function* () {
      yield* [] // satisfies require-yield: this generator only throws
      throw Http.Unauthorized()
    })
    app.listen({ port: 0, adapter })
    const res = await call(fetch)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ handled: true })
  })

  test(`priming (${name}): without onError() a throw before the first yield rejects`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.get('/events', async function* () {
      yield* [] // satisfies require-yield: this generator only throws
      await tick()
      throw new Error('boom')
    })
    app.listen({ port: 0, adapter })
    await expect(call(fetch)).rejects.toThrow('boom')
  })

  test(`priming (${name}): a throw after the first yield errors the stream, status and headers already sent`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.get('/events', async function* (ctx) {
      ctx.response.status = 202
      ctx.response.headers.set('X-Early', '1')
      yield 'one'
      throw new Error('late')
    })
    app.listen({ port: 0, adapter })
    const res = await call(fetch)
    expect(res.status).toBe(202)
    expect(res.headers.get('X-Early')).toBe('1')
    await expect(res.text()).rejects.toThrow('late')
  })

  test(`priming (${name}): an empty generator answers 200 with an empty body`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.get('/events', async function* () {})
    app.get('/sync', function* () {})
    app.listen({ port: 0, adapter })
    for (const path of ['/events', '/sync']) {
      const res = await call(fetch, path)
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('')
    }
  })

  test(`priming (${name}): the first chunk is neither lost nor duplicated, order intact`, async () => {
    const { app, adapter, fetch } = make(setup)
    app.get('/events', async function* () {
      yield 'a'
      yield 'b'
      yield 'c'
    })
    app.get('/sync', function* () {
      yield 'a'
      yield 'b'
      yield 'c'
    })
    app.listen({ port: 0, adapter })
    expect(await (await call(fetch)).text()).toBe('abc')
    expect(await (await call(fetch, '/sync')).text()).toBe('abc')
  })

  test(`priming (${name}): cancelling the response still runs the generator's finally`, async () => {
    const { app, adapter, fetch } = make(setup)
    let cleaned = false
    app.get('/events', async function* () {
      try {
        yield 'first'
        yield 'second'
        yield 'third'
      } finally {
        cleaned = true
      }
    })
    app.listen({ port: 0, adapter })
    const res = await call(fetch)
    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe('first')
    await reader.cancel()
    expect(cleaned).toBe(true)
  })

  test(`priming (${name}): 204 set before the first yield has no body and closes the generator`, async () => {
    const { app, adapter, fetch } = make(setup)
    let cleaned = false
    app.get('/events', async function* (ctx) {
      try {
        ctx.response.status = 204
        await tick()
        yield 'never sent'
      } finally {
        cleaned = true
      }
    })
    app.listen({ port: 0, adapter })
    const res = await call(fetch)
    expect(res.status).toBe(204)
    expect(res.body).toBeNull()
    await tick()
    expect(cleaned).toBe(true)
  })
}

test('priming: a middleware try/catch around next() catches a throw before the first yield', async () => {
  const { adapter, fetch } = createTestAdapter()
  const app = Arcton()
  app.use(async (ctx, next) => {
    try {
      return await next()
    } catch (err) {
      ctx.response.status = 401
      return { caught: (err as Error).message }
    }
  })
  app.get('/events', async function* () {
    yield* [] // satisfies require-yield: this generator only throws
    await tick()
    throw new Error('unauthorized')
  })
  app.listen({ port: 0, adapter })
  const res = await call(fetch)
  expect(res.status).toBe(401)
  expect(await res.json()).toEqual({ caught: 'unauthorized' })
})

test('priming: a middleware short-circuiting with a generator is primed too', async () => {
  const { adapter, fetch } = createTestAdapter()
  const app = Arcton()
  app.use(async function* (ctx: Context) {
    ctx.response.headers.set('Content-Type', 'text/event-stream')
    yield 'from middleware'
  } as never)
  app.get('/events', () => 'handler')
  app.listen({ port: 0, adapter })
  const res = await call(fetch)
  expect(res.headers.get('Content-Type')).toBe('text/event-stream')
  expect(await res.text()).toBe('from middleware')
})

test('priming: a generator body returned by onError() is primed', async () => {
  const { adapter, fetch } = createTestAdapter()
  const app = Arcton()
  app.onError(async function* (_err: unknown, ctx: Context) {
    ctx.response.headers.set('Content-Type', 'text/plain')
    ctx.response.status = 503
    yield 'degraded'
  } as never)
  app.get('/events', () => {
    throw new Error('x')
  })
  app.listen({ port: 0, adapter })
  const res = await call(fetch)
  expect(res.status).toBe(503)
  expect(res.headers.get('Content-Type')).toBe('text/plain')
  expect(await res.text()).toBe('degraded')
})

test('fetch stays synchronous for a plain-object handler and a sync generator handler', () => {
  const { adapter, fetch } = createTestAdapter()
  const app = Arcton()
  app.get('/plain', () => ({ ok: true }))
  app.get('/gen', function* () {
    yield 'a'
  })
  app.listen({ port: 0, adapter })
  const plain = fetch(new Request('http://localhost/plain'), noopContext)
  expect(plain instanceof Response).toBe(true)
  const gen = fetch(new Request('http://localhost/gen'), noopContext)
  expect(gen instanceof Response).toBe(true)
})

test('priming: over a real Bun server the header and status set before the first yield arrive', async () => {
  const app = Arcton()
  app.get('/events', async function* (ctx) {
    ctx.response.headers.set('Content-Type', 'text/event-stream')
    ctx.response.status = 201
    await tick()
    yield 'data: 1\n\n'
    yield 'data: 2\n\n'
  })
  app.get('/fail', async function* () {
    yield* [] // satisfies require-yield: this generator only throws
    await tick()
    throw Http.Unauthorized()
  })
  const server = app.listen({ port: 0, gracefulShutdown: false })
  try {
    const res = await fetch(`http://localhost:${server.port}/events`)
    expect(res.status).toBe(201)
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    expect(await res.text()).toBe('data: 1\n\ndata: 2\n\n')
    const failed = await fetch(`http://localhost:${server.port}/fail`)
    expect(failed.status).toBe(500)
  } finally {
    await server.stop(true)
  }
})

// ── a body materialized more than once ───────────────────────────────────

const passThrough = async (_ctx: Context, next: () => Promise<void>) => {
  await next()
}

test('priming: a mounted module with middleware on both sides streams every chunk', async () => {
  const { adapter, fetch } = createTestAdapter()
  const mod = Arcton({ prefix: '/m' })
  mod.use(passThrough)
  mod.get('/gen', async function* () {
    yield 'a'
    yield 'b'
    yield 'c'
  })
  mod.get('/sync', function* () {
    yield 'a'
    yield 'b'
    yield 'c'
  })
  const app = Arcton()
  app.use(passThrough)
  app.use(mod)
  app.listen({ port: 0, adapter })
  expect(await (await call(fetch, '/m/gen')).text()).toBe('abc')
  expect(await (await call(fetch, '/m/sync')).text()).toBe('abc')
})

test('priming: nested mounts keep every chunk', async () => {
  const { adapter, fetch } = createTestAdapter()
  const inner = Arcton({ prefix: '/in' })
  inner.use(passThrough)
  inner.get('/gen', async function* (ctx) {
    ctx.response.headers.set('Content-Type', 'text/event-stream')
    yield 'a'
    yield 'b'
    yield 'c'
  })
  const middle = Arcton({ prefix: '/mid' })
  middle.use(passThrough)
  middle.use(inner)
  const app = Arcton()
  app.use(passThrough)
  app.use(middle)
  app.listen({ port: 0, adapter })
  const res = await call(fetch, '/mid/in/gen')
  expect(res.headers.get('Content-Type')).toBe('text/event-stream')
  expect(await res.text()).toBe('abc')
})

test('priming: a middleware returning the very same body after next() keeps every chunk', async () => {
  const { adapter, fetch } = createTestAdapter()
  const app = Arcton()
  app.use(async (ctx, next) => {
    await next()
    return ctx.response instanceof Response ? ctx.response.body! : undefined
  })
  app.get('/events', async function* () {
    yield 'a'
    yield 'b'
    yield 'c'
  })
  app.get('/same', async function* () {
    yield 'a'
    yield 'b'
    yield 'c'
  })
  app.listen({ port: 0, adapter })
  expect(await (await call(fetch)).text()).toBe('abc')

  // Re-returning the original generator object itself.
  const { adapter: a2, fetch: f2 } = createTestAdapter()
  const app2 = Arcton()
  let body: AsyncGenerator<string> | undefined
  app2.use(async (_ctx, next) => {
    await next()
    return body
  })
  app2.get('/events', () => {
    body = (async function* () {
      yield 'a'
      yield 'b'
      yield 'c'
    })()
    return body
  })
  app2.listen({ port: 0, adapter: a2 })
  expect(await (await call(f2)).text()).toBe('abc')
})

// ── a re-iterable source shared across requests ──────────────────────────

function makeFeed() {
  return {
    async *[Symbol.asyncIterator]() {
      yield 'a'
      await tick()
      yield 'b'
      yield 'c'
    }
  }
}

test('priming: a module-level re-iterable source serves every sequential request in full', async () => {
  const { adapter, fetch } = createTestAdapter()
  const feed = makeFeed()
  const app = Arcton()
  app.get('/feed', () => feed)
  app.listen({ port: 0, adapter })
  for (let i = 0; i < 3; i++) {
    expect(await (await call(fetch, '/feed')).text()).toBe('abc')
  }
})

test('priming: a re-iterable source serves concurrent requests independently', async () => {
  const { adapter, fetch } = createTestAdapter()
  const feed = makeFeed()
  const app = Arcton()
  app.get('/feed', () => feed)
  app.listen({ port: 0, adapter })
  const [r1, r2] = await Promise.all([
    call(fetch, '/feed'),
    call(fetch, '/feed')
  ])
  expect(r1.body).not.toBe(r2.body)
  const [t1, t2] = await Promise.all([r1.text(), r2.text()])
  expect(t1).toBe('abc')
  expect(t2).toBe('abc')
})

test('priming: a re-iterable source behind a mounted module with middleware on both sides', async () => {
  const { adapter, fetch } = createTestAdapter()
  const feed = makeFeed()
  const mod = Arcton({ prefix: '/m' })
  mod.use(passThrough)
  mod.get('/feed', () => feed)
  const app = Arcton()
  app.use(passThrough)
  app.use(mod)
  app.listen({ port: 0, adapter })
  for (let i = 0; i < 3; i++) {
    expect(await (await call(fetch, '/m/feed')).text()).toBe('abc')
  }
})
