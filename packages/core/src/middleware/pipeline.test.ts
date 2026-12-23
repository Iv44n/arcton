import { expect, test } from 'bun:test'
import type {
  BodyParser,
  Context,
  RouteHandler,
  StandardSchemaV1
} from '@arcton/contracts'
import { ValidationError } from '../errors'
import { bindErrorDispatch, compilePipeline, type Step } from './pipeline'

function runPipeline(
  steps: Step[],
  handler: RouteHandler,
  ctx: Context,
  parsers?: ReadonlyMap<string, BodyParser>
) {
  return compilePipeline(steps, handler, parsers)(ctx)
}

function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    request: new Request('http://localhost/'),
    params: {},
    query: {},
    response: { headers: new Headers() },
    ...overrides
  }
}

function fakeSchema<Input, Output>(
  fn: (v: Input) => Output
): StandardSchemaV1<Input, Output> {
  return {
    '~standard': {
      version: 1,
      vendor: 'fake',
      validate: (value: unknown) => {
        try {
          return { value: fn(value as Input) }
        } catch (err) {
          return { issues: [{ message: (err as Error).message }] }
        }
      }
    }
  }
}

function fakeSchemaIssues(
  issues: ReadonlyArray<StandardSchemaV1.Issue>
): StandardSchemaV1 {
  return {
    '~standard': { version: 1, vendor: 'fake', validate: () => ({ issues }) }
  }
}

function failingSchema(message: string): StandardSchemaV1 {
  return {
    '~standard': {
      version: 1,
      vendor: 'fake',
      validate: () => ({ issues: [{ message }] })
    }
  }
}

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

// ── pure use()-chain onion semantics (ported from compose.ts/compose.test.ts
// before deleting them — compose() duplicated this exact logic and nothing
// imported it outside its own tests; runPipeline's 'use' branch is the one
// real implementation now) ──────────────────────────────────────────────────

test('use-only: pre/post order across two middleware', async () => {
  const order: string[] = []
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        order.push('mw1-pre')
        await next()
        order.push('mw1-post')
      }
    },
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        order.push('mw2-pre')
        await next()
        order.push('mw2-post')
      }
    }
  ]
  const handler = () => {
    order.push('handler')
  }

  await runPipeline(steps, handler, makeCtx())

  expect(order).toEqual([
    'mw1-pre',
    'mw2-pre',
    'handler',
    'mw2-post',
    'mw1-post'
  ])
})

test("use-only: mw calls next() and returns a Body → body = mw's (replace, the return wins)", async () => {
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
        return { fromMw: true }
      }
    }
  ]
  const handler = () => ({ fromHandler: true })

  const body = await runPipeline(steps, handler, makeCtx())

  expect(body).toEqual({ fromMw: true })
})

test('use-only: short-circuit with a Response — body is the exact Response instance (identity)', async () => {
  const response = new Response('ok')
  const steps: Step[] = [{ kind: 'use', fn: () => response }]
  const handler = () => ({ fromHandler: true })

  const body = await runPipeline(steps, handler, makeCtx())

  expect(body).toBe(response)
})

// ── ctx.response materialization ────────────────────────────────────────────
//
// ctx.response holds the pipeline's mutable response-in-progress. It becomes
// the real Response the moment a body finalizes at some layer (handler
// resolving, a short-circuit, or a replace after next()) — before any
// enclosing middleware's post-next() code runs, so that code always sees
// the real thing, never the pre-materialization placeholder.

test('ctx.response is the real Response once the handler resolves, headers stay mutable, status does not', async () => {
  const ctx = makeCtx()
  let sawResponseInstance = false
  let statusAssignmentThrew = false
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (c, next) => {
        await next()
        sawResponseInstance = c.response instanceof Response
        try {
          c.response.status = 204
        } catch {
          statusAssignmentThrew = true
        }
        c.response.headers.set('X-Request-Id', 'abc')
      }
    }
  ]

  await runPipeline(steps, () => ({ ok: true }), ctx)

  expect(sawResponseInstance).toBe(true)
  expect(statusAssignmentThrew).toBe(true)
  expect(ctx.response.status).toBe(200) // unchanged — the throw above didn't apply
  expect(ctx.response.headers.get('X-Request-Id')).toBe('abc') // headers still mutable
  expect(await (ctx.response as Response).json()).toEqual({ ok: true })
})

test('use-only: replacing the body after next() inherits headers already set on ctx.response', async () => {
  const ctx = makeCtx()
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (c, next) => {
        await next()
        c.response.headers.set('X-Trace', 'inner')
        return { replaced: true }
      }
    }
  ]

  await runPipeline(steps, () => ({ original: true }), ctx)

  expect(ctx.response).toBeInstanceOf(Response)
  expect(ctx.response.headers.get('X-Trace')).toBe('inner')
  expect(await (ctx.response as Response).json()).toEqual({ replaced: true })
})

test('use-only: replacing with a raw Response after next() overrides completely, no header inheritance', async () => {
  const ctx = makeCtx()
  const rawReplacement = new Response('replaced', { status: 201 })
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (c, next) => {
        await next()
        c.response.headers.set('X-Trace', 'inner')
        return rawReplacement
      }
    }
  ]

  await runPipeline(steps, () => ({ original: true }), ctx)

  expect(ctx.response).toBe(rawReplacement)
  expect(ctx.response.headers.get('X-Trace')).toBeNull()
  expect(ctx.response.status).toBe(201)
})

test('use-only: a throwing handler propagates, an outer mw with try/catch catches it', async () => {
  const handler = () => {
    throw new Error('handler boom')
  }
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
    }
  ]

  const body = await runPipeline(steps, handler, makeCtx())

  expect(body).toEqual({ caught: 'handler boom' })
})

test('use-only: mw2 throws in pre-code, before calling next() → propagates, catchable by outer mw1', async () => {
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
    {
      kind: 'use',
      fn: () => {
        throw new Error('mw2 pre-code boom')
      }
    }
  ]
  const handler = () => ({ fromHandler: true })

  const body = await runPipeline(steps, handler, makeCtx())

  expect(body).toEqual({ caught: 'mw2 pre-code boom' })
})

test('use-only: mw2 throws in post-code, after calling next() → downstream already ran, still propagates', async () => {
  let handlerCalled = false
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
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
        throw new Error('mw2 post-code boom')
      }
    }
  ]
  const handler = () => {
    handlerCalled = true
  }

  const body = await runPipeline(steps, handler, makeCtx())

  expect(handlerCalled).toBe(true)
  expect(body).toEqual({ caught: 'mw2 post-code boom' })
})

test("use-only: nested short-circuit — outer mw1 returns void, inner mw2 short-circuits → body is mw2's", async () => {
  let handlerCalled = false
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
      }
    },
    { kind: 'use', fn: () => ({ fromMw2: true }) }
  ]
  const handler = () => {
    handlerCalled = true
  }

  const body = await runPipeline(steps, handler, makeCtx())

  expect(handlerCalled).toBe(false)
  expect(body).toEqual({ fromMw2: true })
})

test('use-only: two middleware both return a Body → the outermost one wins', async () => {
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
        return { from: 'mw1' }
      }
    },
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
        return { from: 'mw2' }
      }
    }
  ]
  const handler = () => ({ from: 'handler' })

  const body = await runPipeline(steps, handler, makeCtx())

  expect(body).toEqual({ from: 'mw1' })
})

test('use-only: mw skips next() entirely and returns nothing → rejects, handler never runs', async () => {
  let handlerCalled = false
  const steps: Step[] = [{ kind: 'use', fn: () => {} }]
  const handler = () => {
    handlerCalled = true
    return { fromHandler: true }
  }

  await expect(runPipeline(steps, handler, makeCtx())).rejects.toThrow(
    'Middleware completed without calling next() or returning a response'
  )
  expect(handlerCalled).toBe(false)
})

test('use-only: next() called twice by the same middleware rejects instead of re-running downstream', async () => {
  let handlerCalls = 0
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
        await next()
      }
    }
  ]
  const handler = () => {
    handlerCalls++
  }

  await expect(runPipeline(steps, handler, makeCtx())).rejects.toThrow(
    'next() was already called by this middleware'
  )
  expect(handlerCalls).toBe(1)
})

// ── next() microtask-ordering contract (PIPELINE-006) ───────────────────────
//
// A middleware must link its own completion to next()'s — via `await`,
// `return next()`, or `return await next()` — not call it and move on. The
// three patterns below are the legitimate ways to do that; each must reach
// the real, async handler and materialize its result normally. The fourth
// (fire-and-forget) must be rejected instead of racing the response.

function asyncHandler(order: string[], delayMs = 5) {
  return async () => {
    await new Promise(resolve => setTimeout(resolve, delayMs))
    order.push('handler-done')
    return { fromHandler: true }
  }
}

test('next() contract: await next() — waits for the real async handler, no false positive', async () => {
  const order: string[] = []
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        order.push('mw-pre')
        await next()
        order.push('mw-post')
      }
    }
  ]

  const body = await runPipeline(steps, asyncHandler(order), makeCtx())

  expect(order).toEqual(['mw-pre', 'handler-done', 'mw-post'])
  expect(body).toEqual({ fromHandler: true })
})

test('next() contract: return next() (no await, but chained) — no false positive', async () => {
  const order: string[] = []
  const steps: Step[] = [{ kind: 'use', fn: (_ctx, next) => next() }]

  const body = await runPipeline(steps, asyncHandler(order), makeCtx())

  expect(order).toEqual(['handler-done'])
  expect(body).toEqual({ fromHandler: true })
})

test('next() contract: await next(); return undefined — identical to no return, no false positive', async () => {
  const order: string[] = []
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
        return undefined
      }
    }
  ]

  const body = await runPipeline(steps, asyncHandler(order), makeCtx())

  expect(order).toEqual(['handler-done'])
  expect(body).toEqual({ fromHandler: true })
})

test('next() contract: fire-and-forget (next() called, neither awaited nor returned) rejects instead of racing the response', async () => {
  const order: string[] = []
  const steps: Step[] = [
    {
      kind: 'use',
      fn: (_ctx, next) => {
        order.push('mw-start')
        next() // deliberately not awaited/returned
        order.push('mw-returns-immediately')
      }
    }
  ]
  const ctx = makeCtx()

  await expect(runPipeline(steps, asyncHandler(order), ctx)).rejects.toThrow(
    'Middleware returned before its own next() call finished — did you forget to await it?'
  )
  // The pipeline already rejected before the orphaned handler had a chance to run.
  expect(order).toEqual(['mw-start', 'mw-returns-immediately'])

  await new Promise(resolve => setTimeout(resolve, 20))
  // The orphaned chain does still complete in the background afterwards —
  // detecting the bug doesn't cancel it, it only stops it from silently
  // racing the response that already went out.
  expect(order).toEqual(['mw-start', 'mw-returns-immediately', 'handler-done'])
})

test('next() contract: a fire-and-forget next() that later rejects does not crash the process (no unhandled rejection)', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  try {
    const steps: Step[] = [{ kind: 'use', fn: (_ctx, next) => void next() }]
    const failingHandler = async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
      throw new Error('downstream boom, after the middleware already returned')
    }

    await expect(runPipeline(steps, failingHandler, makeCtx())).rejects.toThrow(
      'Middleware returned before its own next() call finished — did you forget to await it?'
    )

    // Give the orphaned chain time to actually reject in the background.
    await new Promise(resolve => setTimeout(resolve, 20))
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }

  expect(unhandled).toEqual([])
})

test('next() contract: calling next() twice, both fire-and-forget, does not crash the process either', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  try {
    const steps: Step[] = [
      {
        kind: 'use',
        fn: (_ctx, next) => {
          next() // 1st call, fire-and-forget
          next() // 2nd call, also fire-and-forget — rejects immediately
        }
      }
    ]

    await expect(
      runPipeline(steps, () => ({ ok: true }), makeCtx())
    ).rejects.toThrow(
      'Middleware returned before its own next() call finished — did you forget to await it?'
    )

    await new Promise(resolve => setTimeout(resolve, 10))
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }

  expect(unhandled).toEqual([])
})

test('provide → handler: handler sees what was provided', async () => {
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) }
  ]
  const ctx = makeCtx()

  const body = await runPipeline(
    steps,
    c => ({ userId: (c as unknown as { user: { id: string } }).user.id }),
    ctx
  )

  expect(body).toEqual({ userId: 'u1' })
  expect((ctx as unknown as { user: unknown }).user).toEqual({ id: 'u1' })
})

test('provide → provide → handler: composition, the second reads the first', async () => {
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) },
    {
      kind: 'provide',
      fn: ctx => ({
        permissions: [(ctx as unknown as { user: { id: string } }).user.id]
      })
    }
  ]
  const ctx = makeCtx() as unknown as { user: unknown; permissions: unknown }

  await runPipeline(steps, () => undefined, ctx as unknown as Context)

  expect(ctx.user).toEqual({ id: 'u1' })
  expect(ctx.permissions).toEqual(['u1'])
})

test('provide → use → handler: use sees what was provided before it', async () => {
  let sawUserInUse: unknown
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) },
    {
      kind: 'use',
      fn: async (ctx, next) => {
        sawUserInUse = (ctx as unknown as { user: unknown }).user
        await next()
      }
    }
  ]
  const ctx = makeCtx()

  const body = await runPipeline(
    steps,
    c => ({ userId: (c as unknown as { user: { id: string } }).user.id }),
    ctx
  )

  expect(sawUserInUse).toEqual({ id: 'u1' })
  expect(body).toEqual({ userId: 'u1' })
})

test('use → provide → handler: pre-code sees nothing, post-code sees it', async () => {
  let sawInPre: unknown
  let sawInPost: unknown
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (ctx, next) => {
        sawInPre = (ctx as unknown as { user: unknown }).user // provide() hasn't run yet
        await next()
        sawInPost = (ctx as unknown as { user: unknown }).user // it has, by now
      }
    },
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) }
  ]

  await runPipeline(steps, () => undefined, makeCtx())

  expect(sawInPre).toBeUndefined()
  expect(sawInPost).toEqual({ id: 'u1' })
})

test('provide → use → provide → handler: use only sees what came before it (pre-code)', async () => {
  let sawUserInPre: unknown
  let sawPermissionsInPre: unknown
  let sawPermissionsInPost: unknown

  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) },
    {
      kind: 'use',
      fn: async (ctx, next) => {
        const c = ctx as unknown as { user: unknown; permissions: unknown }
        sawUserInPre = c.user
        sawPermissionsInPre = c.permissions // registered before the second provide()
        await next()
        sawPermissionsInPost = c.permissions // it already ran by now
      }
    },
    { kind: 'provide', fn: () => ({ permissions: ['admin'] }) }
  ]
  const ctx = makeCtx()

  const body = await runPipeline(
    steps,
    c => {
      const typed = c as unknown as { user: unknown; permissions: unknown }
      return { user: typed.user, permissions: typed.permissions }
    },
    ctx
  )

  expect(sawUserInPre).toEqual({ id: 'u1' })
  expect(sawPermissionsInPre).toBeUndefined() // the critical assertion
  expect(sawPermissionsInPost).toEqual(['admin'])
  expect(body).toEqual({ user: { id: 'u1' }, permissions: ['admin'] })
})

test('a throwing provide() propagates, catchable by an outer use() with try/catch', async () => {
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
    {
      kind: 'provide',
      fn: () => {
        throw new Error('auth failed')
      }
    }
  ]

  const body = await runPipeline(steps, () => undefined, makeCtx())

  expect(body).toEqual({ caught: 'auth failed' })
})

test('async provide(): the value is available once it resolves', async () => {
  const steps: Step[] = [
    {
      kind: 'provide',
      fn: async () => {
        await new Promise(resolve => setTimeout(resolve, 5))
        return { user: { id: 'delayed' } }
      }
    }
  ]
  const ctx = makeCtx()

  await runPipeline(steps, () => undefined, ctx)

  expect((ctx as unknown as { user: unknown }).user).toEqual({ id: 'delayed' })
})

test('short-circuit in a use() blocks any provide() registered after it', async () => {
  let laterProvideRan = false
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ user: { id: 'u1' } }) },
    { kind: 'use', fn: () => ({ blocked: true }) }, // never calls next()
    {
      kind: 'provide',
      fn: () => {
        laterProvideRan = true
        return { permissions: ['admin'] }
      }
    }
  ]
  const ctx = makeCtx()
  let handlerCalled = false

  const body = await runPipeline(
    steps,
    () => {
      handlerCalled = true
      return { fromHandler: true }
    },
    ctx
  )

  expect(handlerCalled).toBe(false)
  expect(laterProvideRan).toBe(false)
  expect(
    (ctx as unknown as { permissions: unknown }).permissions
  ).toBeUndefined()
  expect(body).toEqual({ blocked: true })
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

// ── validate step ─────────────────────────────────────────────────────────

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
    { kind: 'validate', params: failingSchema('id must be numeric') }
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
  const steps: Step[] = [{ kind: 'validate', params: fakeSchemaIssues(issues) }]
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
      bodyContent: { 'application/vnd.foo': failingSchema('unused') }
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

// ── synchronous completion ──────────────────────────────────────────────────
//
// A chain made only of non-thenable provide() results and a non-thenable
// handler never waits on anything, so runPipeline hands back the body
// itself instead of a Promise. 'use' and 'validate' steps stay async.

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

// The fire-and-forget / skipped-next() diagnostics must not depend on the
// downstream being slow: with a fully synchronous downstream they still fire.

test('sync downstream: a sync middleware that never calls next() and returns nothing → rejects', async () => {
  let handlerCalled = false
  const steps: Step[] = [
    { kind: 'provide', fn: () => ({ a: 1 }) },
    { kind: 'use', fn: () => {} }
  ]
  const handler = () => {
    handlerCalled = true
  }

  await expect(runPipeline(steps, handler, makeCtx())).rejects.toThrow(
    'Middleware completed without calling next() or returning a response'
  )
  expect(handlerCalled).toBe(false)
})

test('sync downstream: an async middleware that never calls next() and returns nothing → rejects', async () => {
  const steps: Step[] = [{ kind: 'use', fn: async () => {} }]

  await expect(
    runPipeline(steps, () => ({ ok: true }), makeCtx())
  ).rejects.toThrow(
    'Middleware completed without calling next() or returning a response'
  )
})

test('sync downstream: sync fire-and-forget next() in front of a sync handler is still reported', async () => {
  const order: string[] = []
  const steps: Step[] = [
    {
      kind: 'use',
      fn: (_ctx, next) => {
        next() // deliberately not awaited/returned
      }
    },
    { kind: 'provide', fn: () => ({ a: 1 }) }
  ]
  const handler = () => {
    order.push('handler')
    return { ok: true }
  }

  await expect(runPipeline(steps, handler, makeCtx())).rejects.toThrow(
    'Middleware returned before its own next() call finished — did you forget to await it?'
  )
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(order).toEqual(['handler']) // the orphaned chain still completes
})

test('sync downstream: async fire-and-forget next() in front of a sync handler is still reported', async () => {
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        next() // deliberately not awaited/returned
      }
    }
  ]

  await expect(
    runPipeline(steps, () => ({ ok: true }), makeCtx())
  ).rejects.toThrow(
    'Middleware returned before its own next() call finished — did you forget to await it?'
  )
})

test('sync downstream: fire-and-forget next() over a sync-throwing handler is reported without an unhandled rejection', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  try {
    const steps: Step[] = [{ kind: 'use', fn: (_ctx, next) => void next() }]
    const handler = () => {
      throw new Error('sync downstream boom')
    }

    await expect(runPipeline(steps, handler, makeCtx())).rejects.toThrow(
      'Middleware returned before its own next() call finished — did you forget to await it?'
    )
    await new Promise(resolve => setTimeout(resolve, 10))
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }

  expect(unhandled).toEqual([])
})

test('sync downstream: next() called twice over a sync handler still rejects the second call', async () => {
  let handlerCalls = 0
  const steps: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
        await next()
      }
    }
  ]
  const handler = () => {
    handlerCalls++
  }

  await expect(runPipeline(steps, handler, makeCtx())).rejects.toThrow(
    'next() was already called by this middleware'
  )
  expect(handlerCalls).toBe(1)
})

test('sync downstream: properly awaited / returned next() over a sync handler has no false positive', async () => {
  const awaited: Step[] = [
    {
      kind: 'use',
      fn: async (_ctx, next) => {
        await next()
      }
    }
  ]
  const returned: Step[] = [{ kind: 'use', fn: (_ctx, next) => next() }]
  const returnedAwaited: Step[] = [
    { kind: 'use', fn: async (_ctx, next) => await next() }
  ]

  for (const steps of [awaited, returned, returnedAwaited]) {
    expect(await runPipeline(steps, () => ({ ok: true }), makeCtx())).toEqual({
      ok: true
    })
  }
})
