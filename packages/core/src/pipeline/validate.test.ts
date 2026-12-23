import { expect, test } from 'bun:test'
import type { StandardSchemaV1 } from '@arcton/contracts'
import { ValidationError } from '../http/errors.ts'
import {
  bindErrorDispatch,
  makeCtx,
  runPipeline
} from '../test-support/pipeline.ts'
import { fakeSchema, rejectingSchema } from '../test-support/schema.ts'
import type { Step } from './step.ts'

test('validate: a params schema overwrites ctx.params with its output, never the raw value', async () => {
  const steps: Step[] = [
    {
      kind: 'validate',
      params: fakeSchema((p: Record<string, string>) => ({ id: Number(p.id) }))
    }
  ]
  const ctx = makeCtx({ params: { id: '42' } })

  const body = await runPipeline(steps, c => ({ id: c.params }), ctx)

  expect(body).toEqual({ id: { id: 42 } })
  expect(ctx.params as unknown).toEqual({ id: 42 })
})

test('validate: a failing params schema short-circuits with 400 and the issues, handler does not run', async () => {
  const steps: Step[] = [
    {
      kind: 'validate',
      params: rejectingSchema([{ message: 'id must be numeric' }])
    }
  ]
  let handlerCalled = false

  const body = await runPipeline(
    steps,
    () => {
      handlerCalled = true
      return { ok: true }
    },
    makeCtx()
  )

  expect(handlerCalled).toBe(false)
  expect(body).toBeInstanceOf(Response)
  expect((body as Response).status).toBe(400)
  expect(await (body as Response).json()).toEqual({
    issues: [{ message: 'id must be numeric' }]
  })
})

test('validate: a bound error dispatch receives the ValidationError, and its Response short-circuits the pipeline', async () => {
  const issues = [{ message: 'id must be numeric' }]
  const steps: Step[] = [{ kind: 'validate', params: rejectingSchema(issues) }]
  const ctx = makeCtx()
  const dispatched: unknown[] = []
  bindErrorDispatch(ctx, async err => {
    dispatched.push(err)
    return new Response('dispatched', { status: 422 })
  })
  let handlerCalled = false

  const body = await runPipeline(
    steps,
    () => {
      handlerCalled = true
    },
    ctx
  )

  expect(handlerCalled).toBe(false)
  expect(dispatched).toHaveLength(1)
  expect(dispatched[0]).toBeInstanceOf(ValidationError)
  expect((dispatched[0] as ValidationError).issues).toBe(issues)
  expect((body as Response).status).toBe(422)
})

test('validate: a failure that is not a request error (a throwing custom parser) is not dispatched — it rejects', async () => {
  const boom = new Error('parser boom')
  const steps: Step[] = [
    {
      kind: 'validate',
      bodyContent: {
        'application/vnd.foo': rejectingSchema([{ message: 'unused' }])
      }
    }
  ]
  const ctx = makeCtx({
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/vnd.foo' },
      body: 'x'
    })
  })
  let dispatched = false
  bindErrorDispatch(ctx, async () => {
    dispatched = true
    return new Response(null)
  })

  await expect(
    runPipeline(
      steps,
      () => undefined,
      ctx,
      new Map([
        [
          'application/vnd.foo',
          () => {
            throw boom
          }
        ]
      ])
    )
  ).rejects.toBe(boom)
  expect(dispatched).toBe(false)
})

test('validate: an optional body with no request body skips parsing and the schema, leaving ctx.body undefined', async () => {
  let schemaCalled = false
  const steps: Step[] = [
    {
      kind: 'validate',
      body: fakeSchema((b: unknown) => {
        schemaCalled = true
        return b
      }),
      bodyOptional: true
    }
  ]
  const ctx = makeCtx({
    request: new Request('http://localhost/', { method: 'POST' })
  })

  const body = await runPipeline(
    steps,
    c => ({ seen: 'body' in c, value: (c as { body?: unknown }).body }),
    ctx
  )

  expect(schemaCalled).toBe(false)
  expect(body).toEqual({ seen: true, value: undefined })
})

test('validate: an optional body that is present is parsed and validated as usual', async () => {
  const steps: Step[] = [
    {
      kind: 'validate',
      body: fakeSchema((b: { name: string }) => ({
        name: b.name.toUpperCase()
      })),
      bodyOptional: true
    }
  ]
  const ctx = makeCtx({
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ivan' })
    })
  })

  const body = await runPipeline(
    steps,
    c => ({ body: (c as unknown as { body: unknown }).body }),
    ctx
  )

  expect(body).toEqual({ body: { name: 'IVAN' } })
})

test('validate: bodyContent picks the schema by request Content-Type and sets ctx.contentType', async () => {
  const steps: Step[] = [
    {
      kind: 'validate',
      bodyContent: {
        'application/json': fakeSchema((b: { n: number }) => ({ json: b.n })),
        'text/plain': fakeSchema((b: string) => ({ text: b }))
      }
    }
  ]
  const ctx = makeCtx({
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: 'hello'
    })
  })

  const body = await runPipeline(
    steps,
    c => ({
      body: (c as unknown as { body: unknown }).body,
      contentType: (c as unknown as { contentType: unknown }).contentType
    }),
    ctx
  )

  expect(body).toEqual({ body: { text: 'hello' }, contentType: 'text/plain' })
})

test('validate: bodyContent answers an unlisted media type with 415 without parsing or validating', async () => {
  let schemaCalled = false
  const steps: Step[] = [
    {
      kind: 'validate',
      bodyContent: {
        'application/json': fakeSchema((b: unknown) => {
          schemaCalled = true
          return b
        })
      }
    }
  ]
  const ctx = makeCtx({
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: '--x--'
    })
  })

  const body = await runPipeline(steps, () => undefined, ctx)

  expect(schemaCalled).toBe(false)
  expect((body as Response).status).toBe(415)
})

test('validate: query schema behaves the same as params', async () => {
  const steps: Step[] = [
    {
      kind: 'validate',
      query: fakeSchema((q: Record<string, string>) => ({
        limit: Number(q.limit)
      }))
    }
  ]
  const ctx = makeCtx({ query: { limit: '10' } })

  await runPipeline(steps, () => undefined, ctx)

  expect(ctx.query as unknown).toEqual({ limit: 10 })
})

test('validate: a body schema reads+validates a JSON request body into ctx.body', async () => {
  const steps: Step[] = [
    {
      kind: 'validate',
      body: fakeSchema((b: { name: string }) => ({
        name: b.name.toUpperCase()
      }))
    }
  ]
  const ctx = makeCtx({
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ivan' })
    })
  })

  const body = await runPipeline(
    steps,
    c => ({ name: (c as unknown as { body: { name: string } }).body.name }),
    ctx
  )

  expect(body).toEqual({ name: 'IVAN' })
})

test('validate: an unsupported body content-type short-circuits with 415, before validate() ever runs', async () => {
  let schemaCalled = false
  const steps: Step[] = [
    {
      kind: 'validate',
      body: fakeSchema((b: unknown) => {
        schemaCalled = true
        return b
      })
    }
  ]
  const ctx = makeCtx({
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/xml' },
      body: 'irrelevant'
    })
  })

  const body = await runPipeline(steps, () => undefined, ctx)

  expect(schemaCalled).toBe(false)
  expect(body).toBeInstanceOf(Response)
  expect((body as Response).status).toBe(415)
})

test('validate: malformed JSON with a JSON content-type short-circuits with 400 issues, not a thrown error', async () => {
  let schemaCalled = false
  const steps: Step[] = [
    {
      kind: 'validate',
      body: fakeSchema((b: unknown) => {
        schemaCalled = true
        return b
      })
    }
  ]
  const ctx = makeCtx({
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json'
    })
  })

  const body = await runPipeline(steps, () => undefined, ctx)

  expect(schemaCalled).toBe(false)
  expect(body).toBeInstanceOf(Response)
  expect((body as Response).status).toBe(400)
  expect(await (body as Response).json()).toEqual({
    issues: [{ message: 'Invalid request body' }]
  })
})

test('validate: params, query and body run together, in that order, all overwriting ctx', async () => {
  const steps: Step[] = [
    {
      kind: 'validate',
      params: fakeSchema((p: Record<string, string>) => ({ id: Number(p.id) })),
      query: fakeSchema((q: Record<string, string>) => ({
        limit: Number(q.limit)
      })),
      body: fakeSchema((b: { name: string }) => ({ name: b.name }))
    }
  ]
  const ctx = makeCtx({
    params: { id: '1' },
    query: { limit: '5' },
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ivan' })
    })
  })

  await runPipeline(steps, () => undefined, ctx)

  expect(ctx.params as unknown).toEqual({ id: 1 })
  expect(ctx.query as unknown).toEqual({ limit: 5 })
  expect((ctx as unknown as { body: unknown }).body).toEqual({ name: 'Ivan' })
})

test('validate: async schema.validate() is awaited before continuing', async () => {
  const asyncSchema: StandardSchemaV1<
    Record<string, string>,
    { id: number }
  > = {
    '~standard': {
      version: 1,
      vendor: 'fake',
      validate: async (v: unknown) => {
        await new Promise(resolve => setTimeout(resolve, 5))
        return { value: { id: Number((v as Record<string, string>).id) } }
      }
    }
  }
  const steps: Step[] = [{ kind: 'validate', params: asyncSchema }]
  const ctx = makeCtx({ params: { id: '7' } })

  await runPipeline(steps, () => undefined, ctx)

  expect(ctx.params as unknown).toEqual({ id: 7 })
})

test('validate: runs after global provide()/use(), before route-level middleware', async () => {
  const order: string[] = []
  const steps: Step[] = [
    {
      kind: 'provide',
      fn: () => {
        order.push('provide')
        return {}
      }
    },
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        order.push('global-use')
        await next()
      }
    },
    {
      kind: 'validate',
      params: fakeSchema((p: Record<string, string>) => {
        order.push('validate')
        return p
      })
    },
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        order.push('route-middleware')
        await next()
      }
    }
  ]

  await runPipeline(
    steps,
    () => {
      order.push('handler')
    },
    makeCtx()
  )

  expect(order).toEqual([
    'provide',
    'global-use',
    'validate',
    'route-middleware',
    'handler'
  ])
})
