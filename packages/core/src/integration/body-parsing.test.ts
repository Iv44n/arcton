import { expect, test } from 'bun:test'
import type { StandardSchemaV1 } from '@arcton/contracts'
import { Arcton } from '../index.ts'
import { call, createTestAdapter } from '../test-support/adapter.ts'
import { fakeSchema, rejectingSchema } from '../test-support/schema.ts'

// ── app.parser() — body parsers ─────────────────────────────────────────────

test('body content: multipart/form-data must be declared — it accepts multipart, validates the FormData and rejects JSON', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.post('/upload', {
    body: {
      content: {
        'multipart/form-data': fakeSchema((f: FormData) => ({
          name: f.get('name')
        }))
      }
    },
    handler: ctx => ctx.body
  })
  app.listen({ port: 0, adapter })

  const form = new FormData()
  form.set('name', 'Ivan')
  const res = await call(
    handler,
    new Request('http://localhost/upload', { method: 'POST', body: form })
  )
  expect(await res.json()).toEqual({ name: 'Ivan' })

  const asJson = await call(
    handler,
    new Request('http://localhost/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
  )
  expect(asJson.status).toBe(415)
})

test('app.parser(): a custom parser handles its registered media type', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.parser('application/vnd.foo', async request => {
    const text = await request.text()
    return { n: Number(text.split(':')[1]) }
  })
  app.post('/foo', {
    body: {
      content: { 'application/vnd.foo': fakeSchema((v: { n: number }) => v) }
    },
    handler: ctx => ctx.body
  })
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    new Request('http://localhost/foo', {
      method: 'POST',
      headers: { 'content-type': 'application/vnd.foo' },
      body: 'FOO:42'
    })
  )
  expect(await res.json()).toEqual({ n: 42 })
})

test('app.parser(): registering the same media type again replaces the previous parser', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()

  app.parser('application/json', async () => ({ from: 'first' }))
  app.parser('application/json', async () => ({ from: 'second' }))
  app.post('/echo', {
    body: fakeSchema((v: { from: string }) => v),
    handler: ctx => ctx.body
  })
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    new Request('http://localhost/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
  )
  expect(await res.json()).toEqual({ from: 'second' })
})

test('app.parser(): a throwing custom parser propagates uncaught', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  const err = new Error('custom parser boom')

  app.parser('application/vnd.foo', () => {
    throw err
  })
  app.post('/foo', {
    body: {
      content: { 'application/vnd.foo': fakeSchema((v: unknown) => ({ v })) }
    },
    handler: ctx => ctx.body
  })
  app.listen({ port: 0, adapter })

  await expect(
    call(
      handler,
      new Request('http://localhost/foo', {
        method: 'POST',
        headers: { 'content-type': 'application/vnd.foo' },
        body: 'irrelevant'
      })
    )
  ).rejects.toBe(err)
})

// ── optional body ────────────────────────────────────────────────────────

const postDismiss = (init: RequestInit = {}) =>
  new Request('http://localhost/dismiss', { method: 'POST', ...init })

test('body optional: a request with no body reaches the handler with ctx.body undefined, without running the schema', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  let schemaCalls = 0
  let seenInMiddleware: unknown = 'unset'
  app.post('/dismiss', {
    body: {
      schema: fakeSchema((b: unknown) => {
        schemaCalls++
        return b
      }),
      optional: true
    },
    middleware: [
      (ctx, next) => {
        seenInMiddleware = ctx.body
        return next()
      }
    ],
    handler: ctx => ({ absent: ctx.body === undefined })
  })
  app.listen({ port: 0, adapter })

  const res = await call(handler, postDismiss())
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ absent: true })
  expect(seenInMiddleware).toBeUndefined()
  expect(schemaCalls).toBe(0)
})

test('body optional: a Content-Type header alone, with no body, still counts as absent', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.post('/dismiss', {
    body: { schema: rejectingSchema(), optional: true },
    handler: ctx => ({ absent: ctx.body === undefined })
  })
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    postDismiss({ headers: { 'content-type': 'application/json' } })
  )
  expect(await res.json()).toEqual({ absent: true })
})

test('body optional: a present {} body is validated by the schema like any other', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.post('/dismiss', {
    body: {
      schema: fakeSchema((b: { reason?: string }) => ({
        reason: b.reason ?? 'none'
      })),
      optional: true
    },
    handler: ctx => ({ body: ctx.body ?? null })
  })
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    postDismiss({
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
  )
  expect(await res.json()).toEqual({ body: { reason: 'none' } })
})

test('body optional: a present body that fails the schema is still a 400 with the issues', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.post('/dismiss', {
    body: { schema: rejectingSchema(), optional: true },
    handler: () => 'ok'
  })
  app.listen({ port: 0, adapter })

  const res = await call(
    handler,
    postDismiss({
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
  )
  expect(res.status).toBe(400)
  expect(await res.json()).toEqual({ issues: [{ message: 'nope' }] })
})

test('body optional: malformed JSON is still a 400, and an unsupported Content-Type still a 415', async () => {
  const { adapter, fetch: handler } = createTestAdapter()
  const app = Arcton()
  app.post('/dismiss', {
    body: { schema: rejectingSchema(), optional: true },
    handler: () => 'ok'
  })
  app.listen({ port: 0, adapter })

  const malformed = await call(
    handler,
    postDismiss({
      headers: { 'content-type': 'application/json' },
      body: 'not json'
    })
  )
  expect(malformed.status).toBe(400)
  expect(await malformed.json()).toEqual({
    issues: [{ message: 'Invalid request body' }]
  })

  const unsupported = await call(
    handler,
    postDismiss({
      headers: { 'content-type': 'application/xml' },
      body: '<x/>'
    })
  )
  expect(unsupported.status).toBe(415)
})

test.each([
  ['a bare schema', (schema: StandardSchemaV1) => schema],
  ['{ schema }', (schema: StandardSchemaV1) => ({ schema })],
  [
    '{ schema, optional: false }',
    (schema: StandardSchemaV1) => ({ schema, optional: false })
  ]
])(
  'body %s stays required: no body is a 415, or a 400 when Content-Type says JSON',
  async (_label, toOption) => {
    const { adapter, fetch: handler } = createTestAdapter()
    const app = Arcton()
    let handlerCalled = false
    app.post('/dismiss', {
      body: toOption(rejectingSchema()) as never,
      handler: () => {
        handlerCalled = true
      }
    })
    app.listen({ port: 0, adapter })

    expect((await call(handler, postDismiss())).status).toBe(415)
    expect(
      (
        await call(
          handler,
          postDismiss({ headers: { 'content-type': 'application/json' } })
        )
      ).status
    ).toBe(400)
    expect(handlerCalled).toBe(false)
  }
)
