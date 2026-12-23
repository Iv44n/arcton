import { expect, test } from 'bun:test'
import { Arcton } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'

test("use(scope, mw): does NOT run on 404/405 — there's no matched route to belong to", async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let scopedCalled = false

  app.use('/api', () => {
    scopedCalled = true
  })
  app.get('/api/users', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/api/missing'))
  expect(res.status).toBe(404)
  expect(scopedCalled).toBe(false)
})

test.each(['/', '/admin/'])(
  "use(%p, auth) protects every route under the scope (no fail-open on '/' or a trailing slash)",
  async scope => {
    const { adapter, fetch: handler } = createTestAdapter()
    const app = Arcton()

    app.use(scope, async (ctx, next) => {
      if (ctx.request.headers.get('x-key') !== 'secret') {
        return new Response('no', { status: 401 })
      }
      await next()
    })
    app.get('/admin/users', () => 'secret-data')
    app.listen({ port: 0, adapter })

    const denied = await call(
      handler,
      new Request('http://localhost/admin/users')
    )
    expect(denied.status).toBe(401)
    const allowed = await call(
      handler,
      new Request('http://localhost/admin/users', {
        headers: { 'x-key': 'secret' }
      })
    )
    expect(allowed.status).toBe(200)
  }
)

test("use('/admin', mw) does not cover routes that merely share the text prefix", async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let calls = 0

  app.use('/admin', () => {
    calls++
  })
  app.get('/administrator', () => 'ok')
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/administrator'))
  expect(calls).toBe(0)
})

// ── use(scope, mw) — path-scoped middleware ─────────────────────────────────

test('use(scope, mw): only runs for routes under that scope', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let authRan = false

  app.use('/api', (_ctx, next) => {
    authRan = true
    return next()
  })
  app.get('/api/users', () => ({ ok: true }))
  app.get('/health', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/health'))
  expect(authRan).toBe(false)

  await call(handler, new Request('http://localhost/api/users'))
  expect(authRan).toBe(true)
})

test('use(scope, mw): matches the scope itself and nested paths, not a mere string prefix', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  const ran: string[] = []

  app.use('/api', (_ctx, next) => {
    ran.push('auth')
    return next()
  })
  app.get('/api', () => ({ ok: true }))
  app.get('/api/users/:id', () => ({ ok: true }))
  app.get('/apiary', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/api'))
  await call(handler, new Request('http://localhost/api/users/1'))
  await call(handler, new Request('http://localhost/apiary'))

  expect(ran).toEqual(['auth', 'auth']) // /apiary did not trigger it
})

test('use(scope, mw): registration-order semantics — only applies to routes registered after it', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let authRan = false

  app.get('/api/users', () => {
    authRan = false
    return { ok: true }
  })
  app.use('/api', (_ctx, next) => {
    authRan = true
    return next()
  })
  app.get('/api/orders', () => {
    return { ok: true }
  })
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/api/users'))
  expect(authRan).toBe(false)

  await call(handler, new Request('http://localhost/api/orders'))
  expect(authRan).toBe(true)
})

test('use(scope, mw): 404 does not run it', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let authRan = false

  app.use('/api', () => {
    authRan = true
  })
  app.get('/api/users', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/api/missing'))
  expect(res.status).toBe(404)
  expect(authRan).toBe(false)
})

test('use(scope, mw): composes with global and route-level middleware in registration order', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  const order: string[] = []

  app.use(async (_ctx, next) => {
    order.push('global')
    await next()
  })
  app.use('/api', async (_ctx, next) => {
    order.push('scoped')
    await next()
  })
  app.get(
    '/api/users',
    async (_ctx, next) => {
      order.push('route')
      await next()
    },
    () => {
      order.push('handler')
      return { ok: true }
    }
  )
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/api/users'))
  expect(order).toEqual(['global', 'scoped', 'route', 'handler'])
})

test('use(scope, mw): rejects a scope with a dynamic or wildcard segment', () => {
  const app = Arcton()
  expect(() => app.use('/api/:id', () => {})).toThrow(/must be a static path/)
  expect(() => app.use('/api/*rest', () => {})).toThrow(/must be a static path/)
})

test('use(scope, mw) inside a prefixed instance compares against the module-local path, not the prefixed one', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton({ prefix: '/api' })
  let ran = false

  app.use('/users', (_ctx, next) => {
    ran = true
    return next()
  })
  app.get('/users', () => ({ ok: true }))
  app.get('/health', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/api/health'))
  expect(ran).toBe(false)

  await call(handler, new Request('http://localhost/api/users'))
  expect(ran).toBe(true)
})

test('use(scope, mw) written with the already-prefixed path does not match — scope stays module-local', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton({ prefix: '/api' })
  let ran = false

  app.use('/api/users', () => {
    ran = true
  })
  app.get('/users', () => ({ ok: true }))
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/api/users'))
  expect(ran).toBe(false)
})
