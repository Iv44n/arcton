import { expect, test } from 'bun:test'
import { Arcton } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'

test('Arcton returns an app with listen()', () => {
  const app = Arcton()
  expect(typeof app.listen).toBe('function')
})

test('Arcton stores the given config', () => {
  const app = Arcton({ prefix: '/api' })
  expect(app.config.prefix).toBe('/api')
})

test('a prefix may end with a slash', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const users = Arcton({ prefix: '/users/' })
  users.get('/', () => ({ list: true }))
  users.get('/:id', ctx => ({ id: ctx.params.id }))
  const app = Arcton({ prefix: '/api/' })
  app.use(users)
  app.listen({ port: 0, adapter, gracefulShutdown: false })

  const list = await call(handler, new Request('http://localhost/api/users'))
  expect(await list.json()).toEqual({ list: true })
  const one = await call(handler, new Request('http://localhost/api/users/7'))
  expect(await one.json()).toEqual({ id: '7' })
})

test('app.get/app.ws register routes served by listen()', async () => {
  const app = Arcton()

  app.get('/health', () => ({ status: 'ok' }))

  app.ws('/chat', {
    message(ws, message) {
      ws.send(message)
    }
  })

  const server = app.listen({ port: 0 })

  const res = await fetch(new URL('/health', server.url))
  expect(await res.json()).toEqual({ status: 'ok' })

  const missing = await fetch(new URL('/missing', server.url))
  expect(missing.status).toBe(404)

  const wsUrl = new URL('/chat', server.url)
  wsUrl.protocol = 'ws:'
  const ws = new WebSocket(wsUrl)
  await new Promise<void>(resolve =>
    ws.addEventListener('open', () => resolve())
  )

  const reply = new Promise<string>(resolve => {
    ws.addEventListener('message', event => resolve(event.data as string))
  })
  ws.send('hello')
  expect(await reply).toBe('hello')

  ws.close()
  server.stop()
})

test('.ws() bypasses the HTTP pipeline entirely — global use()/provide() never run for it', async () => {
  const app = Arcton().provide(() => ({ user: { id: 'u1' } }))
  let middlewareRan = false

  app.use(async (_ctx, next) => {
    middlewareRan = true
    await next()
  })
  app.ws('/chat', {
    open(ws) {
      ws.send('connected')
    },
    message() {}
  })

  const server = app.listen({ port: 0 })
  const wsUrl = new URL('/chat', server.url)
  wsUrl.protocol = 'ws:'
  const ws = new WebSocket(wsUrl)

  const opened = new Promise<string>(resolve => {
    ws.addEventListener('message', event => resolve(event.data as string))
  })
  expect(await opened).toBe('connected')
  expect(middlewareRan).toBe(false)

  ws.close()
  server.stop()
})

test('a handler returning a plain value is auto-mapped to JSON, a Response is passed through', async () => {
  const app = Arcton()

  app.get('/users', () => [{ id: 1 }])
  app.get(
    '/plain',
    () => new Response('hi', { headers: { 'content-type': 'text/plain' } })
  )
  app.get('/empty', () => undefined)

  const server = app.listen({ port: 0 })

  const users = await fetch(new URL('/users', server.url))
  expect(users.headers.get('content-type')).toStartWith('application/json')
  expect(await users.json()).toEqual([{ id: 1 }])

  const plain = await fetch(new URL('/plain', server.url))
  expect(plain.headers.get('content-type')).toBe('text/plain')
  expect(await plain.text()).toBe('hi')

  const empty = await fetch(new URL('/empty', server.url))
  expect(empty.status).toBe(200)
  expect(await empty.text()).toBe('')

  server.stop()
})

test('end-to-end: dynamic route params + 405 with Allow', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.get('/users/:id', ctx => ({ id: ctx.params.id }))
  app.post('/users/:id', ctx => ({ updated: ctx.params.id }))

  app.listen({ port: 0, adapter })

  const get = await call(handler, new Request('http://localhost/users/42'))
  expect(get.status).toBe(200)
  expect(await get.json()).toEqual({ id: '42' })

  const del = await call(
    handler,
    new Request('http://localhost/users/42', { method: 'DELETE' })
  )
  expect(del.status).toBe(405)
  expect(del.headers.get('Allow')).toBe('GET, POST')
})

// ── app.all() ────────────────────────────────────────────────────────────

test('app.all(): a single registration answers every HTTP method Arcton supports', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.all('/api/auth/*path', ctx => ({ path: ctx.params.path }))
  app.listen({ port: 0, adapter })

  for (const method of [
    'GET',
    'POST',
    'PUT',
    'DELETE',
    'PATCH',
    'OPTIONS'
  ] as const) {
    const res = await call(
      handler,
      new Request('http://localhost/api/auth/session', { method })
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ path: 'session' })
  }

  // HEAD mirrors GET but Bun/undici strip the body — only the status is
  // meaningful here.
  const head = await call(
    handler,
    new Request('http://localhost/api/auth/session', { method: 'HEAD' })
  )
  expect(head.status).toBe(200)
})

test('app.all(): a wildcard needs a segment — the bare prefix alone still 404s unless registered separately', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.all('/api/auth/*path', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const bare = await call(handler, new Request('http://localhost/api/auth'))
  expect(bare.status).toBe(404)
})

test('app.all(): registering a specific method on the same path afterwards throws, same as registering that method twice', () => {
  const app = Arcton()
  app.all('/webhook', () => ({ ok: true }))

  expect(() => app.post('/webhook', () => ({ ok: true }))).toThrow(
    'Duplicate route: POST /webhook is already registered'
  )
})

test('app.all(): registering it on a path that already has a specific method throws without partially registering the rest', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.put('/webhook', () => ({ updated: true }))
  expect(() => app.all('/webhook', () => ({ ok: true }))).toThrow(
    'Duplicate route: PUT /webhook is already registered'
  )

  app.listen({ port: 0, adapter })

  // GET/POST/etc. were earlier in ALL_METHODS than the conflicting PUT —
  // none of them should have been registered by the failed app.all() call,
  // so the node still only knows about the original PUT (405, not matched).
  const get = await call(handler, new Request('http://localhost/webhook'))
  expect(get.status).toBe(405)
  expect(get.headers.get('Allow')).toBe('PUT')

  const put = await call(
    handler,
    new Request('http://localhost/webhook', { method: 'PUT' })
  )
  expect(put.status).toBe(200)
  expect(await put.json()).toEqual({ updated: true })
})

test('app.all(): composes with provide()/route-level middleware exactly like get()/post() — the better-auth mount pattern', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton().provide(ctx => ({
    user:
      ctx.request.headers.get('authorization') === 'secret' ? { id: 1 } : null
  }))

  app.all(
    '/api/auth/*path',
    async (ctx, next) => {
      if (!ctx.user) return new Response('Unauthorized', { status: 401 })
      await next()
    },
    ctx => ({ userId: ctx.user!.id, path: ctx.params.path })
  )
  app.listen({ port: 0, adapter })

  const unauthorized = await call(
    handler,
    new Request('http://localhost/api/auth/session', { method: 'POST' })
  )
  expect(unauthorized.status).toBe(401)

  const authorized = await call(
    handler,
    new Request('http://localhost/api/auth/session', {
      method: 'POST',
      headers: { authorization: 'secret' }
    })
  )
  expect(authorized.status).toBe(200)
  expect(await authorized.json()).toEqual({ userId: 1, path: 'session' })
})

// ── ctx.query — end-to-end, not part of the router/MatchResult ──────────────

test('ctx.query: no query string → {}', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => ctx.query)
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(await res.json()).toEqual({})
})

test('ctx.query: a key with no value → empty string', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => ctx.query)
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/?q='))
  expect(await res.json()).toEqual({ q: '' })
})

test('ctx.query: repeated key → last value wins', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => ctx.query)
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/?a=1&a=2'))
  expect(await res.json()).toEqual({ a: '2' })
})

test('ctx.query: "+" decodes as a space', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/', ctx => ctx.query)
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/?a=b+c'))
  expect(await res.json()).toEqual({ a: 'b c' })
})

test('a RouteOptions object with no handler throws at registration, not at request time', () => {
  const app = Arcton()

  expect(() =>
    // @ts-expect-error deliberately missing `handler`
    app.get('/x', {})
  ).toThrow(/requires a "handler" function/)
})

test('route-level middleware: duplicate route registration still throws', () => {
  const app = Arcton()
  app.get(
    '/dup',
    (_ctx, next) => next(),
    () => ({ ok: true })
  )

  expect(() =>
    app.get(
      '/dup',
      (_ctx, next) => next(),
      () => ({ ok: true })
    )
  ).toThrow()
})
