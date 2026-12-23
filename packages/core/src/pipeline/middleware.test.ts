import { expect, test } from 'bun:test'
import { makeCtx, runPipeline } from '../test-support/pipeline.ts'
import type { Step } from './step.ts'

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

test('next() contract: fire-and-forget next() over an async downstream that never really waits is still reported', async () => {
  const forgets: Step = {
    kind: 'use',
    fn: async (_ctx, next) => {
      next() // deliberately not awaited/returned
    }
  }
  const awaits: Step = {
    kind: 'use',
    fn: async (_ctx, next) => {
      await next()
    }
  }
  const shortCircuits: Step = { kind: 'use', fn: async () => ({ ok: true }) }
  const handler = async () => ({ ok: true })

  for (const steps of [
    [forgets],
    [forgets, awaits],
    [forgets, shortCircuits]
  ]) {
    await expect(runPipeline(steps, handler, makeCtx())).rejects.toThrow(
      'did you forget to await it?'
    )
  }
})

test('next() contract: a next() that rejects before it is awaited is still catchable, with no unhandled rejection', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  const failures = [
    () => {
      throw new Error('boom')
    },
    async () => {
      throw new Error('boom')
    }
  ]
  try {
    for (const handler of failures) {
      const steps: Step[] = [
        {
          kind: 'use',
          fn: async (_ctx, next) => {
            const pending = next()
            await new Promise(resolve => setTimeout(resolve, 5))
            try {
              await pending
            } catch (err) {
              return { caught: (err as Error).message }
            }
          }
        }
      ]
      expect(await runPipeline(steps, handler, makeCtx())).toEqual({
        caught: 'boom'
      })
    }
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }

  expect(unhandled).toEqual([])
})
