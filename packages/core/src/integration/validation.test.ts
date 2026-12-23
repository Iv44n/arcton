import { expect, test } from 'bun:test'
import { Arcton } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'
import { fakeSchema } from '../test-support/schema.ts'

// ── get/post(path, options) — validation ──────────────────────────────────

test('get(path, options): a params schema coerces params for the handler', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.get('/users/:id', {
    params: fakeSchema((p: Record<string, string>) => ({ id: Number(p.id) })),
    handler: ctx => ({ id: ctx.params.id, type: typeof ctx.params.id })
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/users/42'))
  expect(await res.json()).toEqual({ id: 42, type: 'number' })
})

test('get(path, options): a failing params schema returns 400 with issues, handler does not run', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let handlerCalled = false

  app.get('/users/:id', {
    params: fakeSchema((p: Record<string, string>) => {
      if (Number.isNaN(Number(p.id))) throw new Error('id must be numeric')
      return { id: Number(p.id) }
    }),
    handler: () => {
      handlerCalled = true
      return { ok: true }
    }
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/users/abc'))
  expect(handlerCalled).toBe(false)
  expect(res.status).toBe(400)
  expect(await res.json()).toEqual({
    issues: [{ message: 'id must be numeric' }]
  })
})

test('post(path, options): a body schema validates a JSON body into ctx.body', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.post('/users', {
    body: fakeSchema((b: { name: string }) => ({ name: b.name.trim() })),
    handler: ctx => ({ name: ctx.body.name })
  })
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    new Request('http://localhost/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '  Ivan  ' })
    })
  )
  expect(await res.json()).toEqual({ name: 'Ivan' })
})

test('post(path, options): an unsupported body content-type returns 415', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.post('/users', {
    body: fakeSchema((b: { name: string }) => b),
    handler: ctx => ({ name: ctx.body.name })
  })
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    new Request('http://localhost/users', {
      method: 'POST',
      headers: { 'content-type': 'application/xml' },
      body: 'not json'
    })
  )
  expect(res.status).toBe(415)
})

test('get(path, options): combined with provide() and route-level middleware', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton().provide(() => ({ user: { id: 'u1' } }))
  let sawInMiddleware: unknown

  app.get('/users/:id', {
    params: fakeSchema((p: Record<string, string>) => ({ id: Number(p.id) })),
    middleware: [
      async (ctx, next) => {
        sawInMiddleware = { id: ctx.params.id, user: ctx.user }
        await next()
      }
    ],
    handler: ctx => ({ id: ctx.params.id, user: ctx.user })
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/users/9'))
  expect(sawInMiddleware).toEqual({ id: 9, user: { id: 'u1' } })
  expect(await res.json()).toEqual({ id: 9, user: { id: 'u1' } })
})

test('get(path, options): global middleware still sees raw, un-coerced params/query', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let sawInGlobal: unknown

  app.use(async (ctx, next) => {
    sawInGlobal = ctx.params
    await next()
  })
  app.get('/users/:id', {
    params: fakeSchema((p: Record<string, string>) => ({ id: Number(p.id) })),
    handler: ctx => ({ id: ctx.params.id })
  })
  app.listen({ port: 0, adapter })

  await call(handler, new Request('http://localhost/users/9'))
  expect(sawInGlobal).toEqual({ id: '9' }) // raw string, not coerced
})

test('get(path, handler): plain-handler shape is unaffected — no validate step, no schema', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.get('/users/:id', ctx => ({
    id: ctx.params.id,
    type: typeof ctx.params.id
  }))
  app.listen({ port: 0, adapter })

  const res = await call(handler, new Request('http://localhost/users/42'))
  expect(await res.json()).toEqual({ id: '42', type: 'string' })
})
