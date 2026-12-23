import { expect, test } from 'bun:test'
import type { Context } from '@arcton/contracts'
import { makeCtx, runPipeline } from '../test-support/pipeline.ts'
import { fakeSchema } from '../test-support/schema.ts'
import type { Step } from './step.ts'

test('empty pipeline uses the fast path: same shape as calling the handler directly', () => {
  const cachedPromise = Promise.resolve<{ ok: true }>({ ok: true })
  const handler = () => cachedPromise

  const result = runPipeline([], handler, makeCtx())

  expect(result).toBe(cachedPromise)
})

test('empty pipeline fast path: a synchronous throw in the handler escapes runPipeline(...) itself', () => {
  const handler = () => {
    throw new Error('sync boom')
  }

  expect(() => runPipeline([], handler, makeCtx())).toThrow('sync boom')
})

test('concurrent requests through the same steps array do not cross-contaminate', async () => {
  // Same `steps` reused across "requests" (mirrors the real Arcton() closure
  // model: provide()/use() registered once, run per request). Different
  // delays on purpose — if anything were shared instead of per-ctx, the
  // faster request resolving first would corrupt the slower one's result.
  const steps: Step[] = [
    {
      kind: 'provide',
      fn: async (ctx: Context) => {
        const delay = ctx.request.headers.get('x-delay')
        await new Promise(resolve => setTimeout(resolve, Number(delay)))
        return { user: { id: ctx.request.headers.get('x-user') } }
      }
    }
  ]

  function makeRequestCtx(user: string, delay: number): Context {
    return {
      ...makeCtx(),
      request: new Request('http://localhost/', {
        headers: { 'x-user': user, 'x-delay': String(delay) }
      })
    }
  }

  const ctxSlow = makeRequestCtx('slow-user', 20)
  const ctxFast = makeRequestCtx('fast-user', 1)

  const [slowBody, fastBody] = await Promise.all([
    runPipeline(
      steps,
      c => ({ id: (c as unknown as { user: { id: string } }).user.id }),
      ctxSlow
    ),
    runPipeline(
      steps,
      c => ({ id: (c as unknown as { user: { id: string } }).user.id }),
      ctxFast
    )
  ])

  expect(slowBody).toEqual({ id: 'slow-user' })
  expect(fastBody).toEqual({ id: 'fast-user' })
  expect((ctxSlow as unknown as { user: unknown }).user).toEqual({
    id: 'slow-user'
  })
  expect((ctxFast as unknown as { user: unknown }).user).toEqual({
    id: 'fast-user'
  })
})

test('route-level middleware appended to a global-steps snapshot sees what was already provided', async () => {
  // Mirrors how Arcton's route() actually builds a route's composed
  // handler (packages/core/src/index.ts): route-level middleware is
  // appended as 'use' steps to a *snapshot* of the global steps taken at
  // registration time — one flat runPipeline call, not a nested compose().
  // Snapshotting (not reading the live global `steps` array) is what gives
  // registration-order semantics: a route only ever sees use()/provide()
  // calls that happened before it was registered.
  const routeMiddleware = async (ctx: Context, next: () => Promise<void>) => {
    expect((ctx as unknown as { user: unknown }).user).toEqual({ id: 'u1' })
    await next()
  }
  const routeHandler = (ctx: Context) => ({
    userId: (ctx as unknown as { user: { id: string } }).user.id
  })

  const globalStepsAtRegistration: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) }
  ]
  const routeSteps: Step[] = [
    ...globalStepsAtRegistration,
    { kind: 'use', fn: routeMiddleware }
  ]
  const ctx = makeCtx()

  const body = await runPipeline(routeSteps, routeHandler, ctx)

  expect(body).toEqual({ userId: 'u1' })
})

test('sync: sync provide + sync handler → runPipeline returns the body synchronously, not a Promise', () => {
  const ctx = makeCtx()
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) },
    { kind: 'provide', fn: () => ({ role: 'admin' }) }
  ]

  const result = runPipeline(
    steps,
    c => ({ id: (c as unknown as { user: { id: string } }).user.id }),
    ctx
  )

  expect(result).not.toBeInstanceOf(Promise)
  expect(result).toEqual({ id: 'u1' })
  expect((ctx as unknown as { role: unknown }).role).toBe('admin')
  expect(ctx.response).toBeInstanceOf(Response) // materialized synchronously
})

test('sync: a sync handler returning nothing completes synchronously with undefined', () => {
  const result = runPipeline(
    [{ kind: 'provide', fn: () => ({ a: 1 }) }],
    () => undefined,
    makeCtx()
  )

  expect(result).toBeUndefined()
})

test('sync: an async provide() still works and makes the result a Promise', async () => {
  const ctx = makeCtx()
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ first: 1 }) },
    { kind: 'provide', fn: async () => ({ second: 2 }) },
    { kind: 'provide', fn: () => ({ third: 3 }) }
  ]

  const result = runPipeline(steps, () => ({ ok: true }), ctx)

  expect(result).toBeInstanceOf(Promise)
  expect(await result).toEqual({ ok: true })
  expect(ctx).toMatchObject({ first: 1, second: 2, third: 3 })
})

test('sync: a thenable (non-Promise) provide() result is awaited like await would', async () => {
  const thenable = {
    then: (resolve: (v: unknown) => void) => resolve({ viaThenable: true })
  }
  const ctx = makeCtx()

  const result = runPipeline(
    [{ kind: 'provide', fn: () => thenable }],
    () => ({ ok: true }),
    ctx
  )

  expect(result).toBeInstanceOf(Promise)
  expect(await result).toEqual({ ok: true })
  expect((ctx as unknown as { viaThenable: unknown }).viaThenable).toBe(true)
})

test('sync: an async handler after sync provide() → Promise, body still materialized', async () => {
  const ctx = makeCtx()

  const result = runPipeline(
    [{ kind: 'provide', fn: () => ({ a: 1 }) }],
    async () => ({ fromAsync: true }),
    ctx
  )

  expect(result).toBeInstanceOf(Promise)
  expect(await result).toEqual({ fromAsync: true })
  expect(await (ctx.response as Response).json()).toEqual({ fromAsync: true })
})

test('sync: a synchronous throw in provide() surfaces as a rejection, never a sync throw', async () => {
  const steps: Step[] = [
    {
      kind: 'provide',
      fn: () => {
        throw new Error('provide boom')
      }
    }
  ]

  let result: unknown
  expect(() => {
    result = runPipeline(steps, () => undefined, makeCtx())
  }).not.toThrow()
  await expect(result).rejects.toThrow('provide boom')
})

test('sync: a synchronous throw in the handler (after a provide) surfaces as a rejection', async () => {
  const steps: Step[] = [{ kind: 'provide', fn: () => ({ a: 1 }) }]
  const handler = () => {
    throw new Error('handler boom')
  }

  let result: unknown
  expect(() => {
    result = runPipeline(steps, handler, makeCtx())
  }).not.toThrow()
  await expect(result).rejects.toThrow('handler boom')
})

test('sync: a synchronous throw in a middleware surfaces as a rejection, never a sync throw', async () => {
  const steps: Step[] = [
    {
      kind: 'use',
      fn: () => {
        throw new Error('mw boom')
      }
    }
  ]

  let result: unknown
  expect(() => {
    result = runPipeline(steps, () => undefined, makeCtx())
  }).not.toThrow()
  await expect(result).rejects.toThrow('mw boom')
})

test('sync: a sync throw downstream of a provide() is catchable by an outer use() with try/catch', async () => {
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        try {
          await next()
        } catch (err) {
          return { caught: (err as Error).message }
        }
      }
    },
    { kind: 'provide', fn: () => ({ a: 1 }) }
  ]

  const body = await runPipeline(
    steps,
    () => {
      throw new Error('sync handler boom')
    },
    makeCtx()
  )

  expect(body).toEqual({ caught: 'sync handler boom' })
})

test('sync: post-next() header mutation sticks with a sync handler and sync provide()', async () => {
  const ctx = makeCtx()
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (c, next) => {
        await next()
        c.response.headers.set('X-Request-Id', 'abc')
      }
    },
    { kind: 'provide', fn: () => ({ user: 'u1' }) }
  ]

  const body = await runPipeline(steps, () => ({ ok: true }), ctx)

  expect(body).toEqual({ ok: true })
  expect(ctx.response).toBeInstanceOf(Response)
  expect(ctx.response.headers.get('X-Request-Id')).toBe('abc')
  expect(await (ctx.response as Response).json()).toEqual({ ok: true })
})

test('sync: a validate step stays async even with sync schemas and handler', async () => {
  const steps: Step[] = [
    { kind: 'validate', query: fakeSchema((q: unknown) => q) }
  ]

  const result = runPipeline(steps, () => ({ ok: true }), makeCtx())

  expect(result).toBeInstanceOf(Promise)
  expect(await result).toEqual({ ok: true })
})
