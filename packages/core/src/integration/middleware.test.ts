import { expect, test } from 'bun:test'
import { Arcton, Http } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'

test('app.use: a global middleware setting a header on the way out reaches the Response', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.use(async (ctx, next) => {
    await next()
    ctx.response.headers.set('X-Powered-By', 'arcton')
  })
  app.get('/', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('X-Powered-By')).toBe('arcton')
})

test('app.use: replacing the body after next() inherits headers already set on ctx.response', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.use(async (ctx, next) => {
    await next()
    ctx.response.headers.set('X-Trace', 'outer')
    return { replaced: true }
  })
  app.get('/', () => ({ original: true }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.headers.get('X-Trace')).toBe('outer')
  expect(await res.json()).toEqual({ replaced: true })
})

test('app.use: replacing with a raw Response after next() overrides completely, no header inheritance', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.use(async (ctx, next) => {
    await next()
    ctx.response.headers.set('X-Trace', 'outer')
    return new Response('replaced', { status: 201 })
  })
  app.get('/', () => ({ original: true }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(res.status).toBe(201)
  expect(res.headers.get('X-Trace')).toBeNull()
  expect(await res.text()).toBe('replaced')
})

test('app.use: short-circuit middleware returning an object skips the handler', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let handlerCalled = false

  app.use(() => ({ blocked: true }))
  app.get('/', () => {
    handlerCalled = true
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/'))
  expect(handlerCalled).toBe(false)
  expect(await res.json()).toEqual({ blocked: true })
})

test('app.use: middleware never calling next() and returning nothing rejects — handler never runs', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let handlerCalled = false

  app.use(async () => {})
  app.get('/', () => {
    handlerCalled = true
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  await expect(call(handler, new Request('http://localhost/'))).rejects.toThrow(
    'Middleware completed without calling next() or returning a response'
  )
  expect(handlerCalled).toBe(false)
})

test('app.use: middleware calling next() twice surfaces as an uncaught error, not a double-executed handler', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let handlerCalls = 0

  app.use(async (_ctx, next) => {
    await next()
    await next()
  })
  app.get('/', () => {
    handlerCalls++
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  await expect(call(handler, new Request('http://localhost/'))).rejects.toThrow(
    'next() was already called by this middleware'
  )
  expect(handlerCalls).toBe(1)
})

test("an unmatched route resolves directly to Http.NotFound()'s shape, without throwing or needing any registered middleware", async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.get('/exists', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/missing'))

  expect(res.status).toBe(404)
  const notFound = Http.NotFound()
  expect(await res.json()).toEqual({
    code: notFound.code,
    message: notFound.message
  })
})

test('app.use: global middleware runs on 404, e.g. to set CORS headers on it', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let middlewareCalled = false

  app.use(async (ctx, next) => {
    middlewareCalled = true
    await next()
    ctx.response.headers.set('Access-Control-Allow-Origin', '*')
  })
  app.get('/exists', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/missing'))
  expect(res.status).toBe(404)
  expect(middlewareCalled).toBe(true)
  expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
})

test('app.use: global middleware runs on 405, alongside the Allow header', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.use(async (ctx, next) => {
    await next()
    ctx.response.headers.set('X-Powered-By', 'arcton')
  })
  app.get('/users', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    new Request('http://localhost/users', { method: 'POST' })
  )
  expect(res.status).toBe(405)
  expect(res.headers.get('Allow')).toBe('GET')
  expect(res.headers.get('X-Powered-By')).toBe('arcton')
})

test("app.use: applies to 404/405 regardless of registration order relative to routes (unlike a route's own snapshot)", async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.get('/exists', () => ({ ok: true })) // registered BEFORE the use() below
  app.use(async (ctx, next) => {
    await next()
    ctx.response.headers.set('X-Trace', 'yes')
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/missing'))
  expect(res.status).toBe(404)
  expect(res.headers.get('X-Trace')).toBe('yes')
})

test('route-level middleware does NOT run on 404/405', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let routeMwCalled = false

  app.get(
    '/users',
    async (_ctx, next) => {
      routeMwCalled = true
      await next()
    },
    () => ({ ok: true })
  )
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    new Request('http://localhost/users', { method: 'POST' })
  )
  expect(res.status).toBe(405)
  expect(routeMwCalled).toBe(false)
})

test('app.provide: a provided value is flat on ctx for handlers registered after it', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton().provide(async () => ({ user: { id: 'u1' } }))

  app.get('/me', ({ user }) => ({ userId: user.id }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/me'))
  expect(await res.json()).toEqual({ userId: 'u1' })
})

test('app.provide: composes — a later provide() reads what an earlier one added', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
    .provide(async () => ({ user: { id: 'u1' } }))
    .provide(async ({ user }) => ({ permissions: [user.id] }))

  app.get('/whoami', ({ user, permissions }) => ({ user, permissions }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/whoami'))
  expect(await res.json()).toEqual({ user: { id: 'u1' }, permissions: ['u1'] })
})

test('app.provide: a use() registered after it can read the provided value', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton().provide(() => ({ user: { id: 'u1' } }))
  let sawUser: unknown

  app.use(async (ctx, next) => {
    sawUser = ctx.user
    await next()
  })
  app.get('/', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/'))
  expect(sawUser).toEqual({ id: 'u1' })
})

test('route-level middleware: runs only for that route, nested inside global middleware', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  const order: string[] = []

  app.use(async (_ctx, next) => {
    order.push('global-pre')
    await next()
    order.push('global-post')
  })
  app.get(
    '/protected',
    async (_ctx, next) => {
      order.push('route-mw-pre')
      await next()
      order.push('route-mw-post')
    },
    () => {
      order.push('handler')
      return { ok: true }
    }
  )
  app.get('/public', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/protected'))
  expect(order).toEqual([
    'global-pre',
    'route-mw-pre',
    'handler',
    'route-mw-post',
    'global-post'
  ])

  order.length = 0
  await call(handler, new Request('http://localhost/public'))
  expect(order).toEqual(['global-pre', 'global-post'])
})

test('route-level middleware + provide(): both params and provided context are visible together', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton().provide(() => ({ user: { id: 'u1' } }))

  app.get(
    '/users/:id/profile',
    async (ctx, next) => {
      expect(ctx.params.id).toBe('42')
      expect(ctx.user).toEqual({ id: 'u1' })
      await next()
    },
    ({ params, user }) => ({ routeId: params.id, userId: user.id })
  )
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    new Request('http://localhost/users/42/profile')
  )
  expect(await res.json()).toEqual({ routeId: '42', userId: 'u1' })
})

test('route-level middleware: 405 does not run it', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let middlewareCalled = false

  app.get(
    '/x',
    (_ctx, next) => {
      middlewareCalled = true
      return next()
    },
    () => ({ ok: true })
  )
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    new Request('http://localhost/x', { method: 'POST' })
  )
  expect(res.status).toBe(405)
  expect(middlewareCalled).toBe(false)
})

test('route-level middleware: a global middleware returning a Body after next() overrides the route body', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.use(async (_ctx, next) => {
    await next()
    return { from: 'global' }
  })
  app.get(
    '/x',
    async (_ctx, next) => {
      await next()
      return { from: 'route' }
    },
    () => ({ from: 'handler' })
  )
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/x'))
  expect(await res.json()).toEqual({ from: 'global' })
})

test('registration order: a route registered before app.use() is not affected by it', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let middlewareCalled = false

  app.get('/before', () => ({ ok: true }))
  app.use((_ctx, next) => {
    middlewareCalled = true
    return next()
  })
  app.get('/after', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/before'))
  expect(middlewareCalled).toBe(false)

  await call(handler, new Request('http://localhost/after'))
  expect(middlewareCalled).toBe(true)
})

test('registration order: a route registered before app.provide() does not receive it', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.get('/before', ctx => ({
    user: (ctx as unknown as { user?: unknown }).user
  }))
  const withAuth = app.provide(() => ({ user: { id: 'u1' } }))
  withAuth.get('/after', ({ user }) => ({ user }))
  app.listen({ port: 0, adapter })

  const before = await call(handler, new Request('http://localhost/before'))
  expect(await before.json()).toEqual({})

  const after = await call(handler, new Request('http://localhost/after'))
  expect(await after.json()).toEqual({ user: { id: 'u1' } })
})

test('registration order: interleaving use()/get() runs each route only against what preceded it', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  const order: string[] = []

  app.use(async (_ctx, next) => {
    order.push('A')
    await next()
  })
  app.get('/one', () => {
    order.push('handler-one')
    return { ok: true }
  })
  app.use(async (_ctx, next) => {
    order.push('B')
    await next()
  })
  app.get('/two', () => {
    order.push('handler-two')
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/one'))
  expect(order).toEqual(['A', 'handler-one'])

  order.length = 0
  await call(handler, new Request('http://localhost/two'))
  expect(order).toEqual(['A', 'B', 'handler-two'])
})
