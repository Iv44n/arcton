import { expect, test } from 'bun:test'
import type { RuntimeAdapter } from '@arcton/contracts'
import { Arcton } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'

test("mounting a module warns when a parent's scoped middleware covers its routes", () => {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (message: string) => void warnings.push(message)
  try {
    const guarded = Arcton({ prefix: '/admin' })
    guarded.get('/stats', () => 'stats')
    const other = Arcton({ prefix: '/public' })
    other.get('/info', () => 'info')

    Arcton()
      .use('/admin', async (_ctx, next) => {
        await next()
      })
      .use(guarded)
      .use(other)
  } finally {
    console.warn = original
  }

  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toContain("use('/admin'")
})

test("the mount warning compares a parent's scope the way its own routes do, ignoring its prefix", () => {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (message: string) => void warnings.push(message)
  try {
    const guarded = Arcton({ prefix: '/admin' })
    guarded.get('/stats', () => 'stats')
    Arcton({ prefix: '/v1' })
      .use('/admin', async (_ctx, next) => {
        await next()
      })
      .use(guarded)

    const other = Arcton({ prefix: '/admin' })
    other.get('/stats', () => 'stats')
    Arcton({ prefix: '/v1' })
      .use('/v1/admin', async (_ctx, next) => {
        await next()
      })
      .use(other)
  } finally {
    console.warn = original
  }

  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toContain("use('/admin'")
})

// ── ArctonConfig.prefix ──────────────────────────────────────────────────

test('ArctonConfig.prefix is applied to routes registered directly on this instance', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton({ prefix: '/api' })

  app.get('/users', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const prefixed = await call(
    handler,
    new Request('http://localhost/api/users')
  )
  expect(prefixed.status).toBe(200)

  const unprefixed = await call(handler, new Request('http://localhost/users'))
  expect(unprefixed.status).toBe(404)
})

test('prefix "/" is equivalent to no prefix at all', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton({ prefix: '/' })

  app.get('/users', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/users'))
  expect(res.status).toBe(200)
})

test('a dynamic/wildcard prefix is rejected at Arcton() construction time', () => {
  expect(() => Arcton({ prefix: '/api/:id' })).toThrow(/must be a static path/)
  expect(() => Arcton({ prefix: '/api/*rest' })).toThrow(
    /must be a static path/
  )
})

test('ws() on a prefixed instance registers the ws route under that prefix', () => {
  let capturedWsRoutes: { path: string }[] = []
  const adapter: RuntimeAdapter = {
    name: 'test',
    version: '0.0.0',
    capabilities: { websocket: true },
    serve(options) {
      capturedWsRoutes = options.websocket ?? []
      return {
        port: options.port,
        url: new URL(`http://localhost:${options.port}`),
        stop() {}
      }
    }
  }
  const app = Arcton({ prefix: '/api' })

  app.ws('/chat', { message() {} })
  app.listen({ port: 0, adapter })

  expect(capturedWsRoutes.map(route => route.path)).toEqual(['/api/chat'])
})

// ── use(subApp) — module composition ────────────────────────────────────

test(".use(subApp) mounts a module — its own prefix combines with the mounting app's", async () => {
  const { adapter, fetch: handler } = createTestAdapter()

  const users = Arcton({ prefix: '/users' })
  users.get('/', () => ({ list: true }))
  users.get('/:id', ctx => ({ id: ctx.params.id }))

  const app = Arcton({ prefix: '/api' })
  app.use(users)
  app.listen({ port: 0, adapter })

  const list = await call(handler, new Request('http://localhost/api/users'))
  expect(await list.json()).toEqual({ list: true })

  const one = await call(handler, new Request('http://localhost/api/users/42'))
  expect(await one.json()).toEqual({ id: '42' })
})

test('.use(subApp): use()/provide() registered on the parent before the mount reach the module; after, do not', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const order: string[] = []

  const users = Arcton({ prefix: '/users' })
  users.get('/', ctx => {
    order.push('handler')
    return { db: (ctx as unknown as { db: string }).db }
  })

  const app = Arcton({ prefix: '/api' })
  app.use(async (_ctx, next) => {
    order.push('before')
    await next()
  })
  app.provide(() => ({ db: 'connected' }))
  app.use(users)
  app.use(async (_ctx, next) => {
    order.push('after')
    await next()
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/api/users'))
  expect(await res.json()).toEqual({ db: 'connected' })
  expect(order).toEqual(['before', 'handler'])
})

test('.use(subApp): a scoped use() on the parent does not reach a mounted module', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  let scopedRan = false

  const users = Arcton({ prefix: '/users' })
  users.get('/', () => ({ ok: true }))

  const app = Arcton({ prefix: '/api' })
  app.use('/api/users', () => {
    scopedRan = true
  })
  app.use(users)
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/api/users'))
  expect(scopedRan).toBe(false)
})

test("a module's own use(scope, mw) still applies correctly after being mounted", async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  let ran = false

  const users = Arcton({ prefix: '/users' })
  users.use('/settings', (_ctx, next) => {
    ran = true
    return next()
  })
  users.get('/', () => ({ list: true }))
  users.get('/settings', () => ({ settings: true }))

  const app = Arcton({ prefix: '/api' })
  app.use(users)
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/api/users'))
  expect(ran).toBe(false)

  await call(handler, new Request('http://localhost/api/users/settings'))
  expect(ran).toBe(true)
})

test('.use(subApp): a ws() route registered inside a module gets both prefixes applied when mounted', () => {
  let capturedWsRoutes: { path: string }[] = []
  const adapter: RuntimeAdapter = {
    name: 'test',
    version: '0.0.0',
    capabilities: { websocket: true },
    serve(options) {
      capturedWsRoutes = options.websocket ?? []
      return {
        port: options.port,
        url: new URL(`http://localhost:${options.port}`),
        stop() {}
      }
    }
  }

  const chat = Arcton({ prefix: '/chat' })
  chat.ws('/room', { message() {} })

  const app = Arcton({ prefix: '/api' })
  app.use(chat)
  app.listen({ port: 0, adapter })

  expect(capturedWsRoutes.map(route => route.path)).toEqual(['/api/chat/room'])
})

test('.use(subApp): modules nest — a module composed of a sub-module mounts correctly', async () => {
  const { adapter, fetch: handler } = createTestAdapter()

  const profile = Arcton({ prefix: '/profile' })
  profile.get('/', () => ({ profile: true }))

  const users = Arcton({ prefix: '/users' })
  users.use(profile)
  users.get('/', () => ({ users: true }))

  const app = Arcton({ prefix: '/api' })
  app.use(users)
  app.listen({ port: 0, adapter })

  const usersRes = await call(
    handler,
    new Request('http://localhost/api/users')
  )
  expect(await usersRes.json()).toEqual({ users: true })

  const profileRes = await call(
    handler,
    new Request('http://localhost/api/users/profile')
  )
  expect(await profileRes.json()).toEqual({ profile: true })
})

test('.use(subApp): a duplicate (method, path) after mounting throws, same as a direct duplicate insert', () => {
  const users = Arcton({ prefix: '/users' })
  users.get('/', () => ({ ok: true }))

  const app = Arcton({ prefix: '/api' })
  app.get('/users', () => ({ ok: true }))

  expect(() => app.use(users)).toThrow(/Duplicate route/)
})

test('use() rejects a value that is neither a middleware function, a (scope, middleware) pair, nor an Arcton app', () => {
  const app = Arcton()
  expect(() =>
    (app.use as (value: unknown) => unknown)({ not: 'an arcton app' })
  ).toThrow(/expects a middleware function/)
})
