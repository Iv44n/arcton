import { expect, spyOn, test } from 'bun:test'
import type { Context, Middleware } from '@arcton/contracts'
import { makeCtx, runPipeline } from '../test-support/pipeline.ts'
import type { Step } from './step.ts'

const use = (fn: Middleware): Step => ({ kind: 'use', fn })
const wait = () => Bun.sleep(0)

async function outcome(steps: Step[], handler: () => object | Promise<object>) {
  const ctx = makeCtx()
  try {
    await runPipeline(steps, handler, ctx)
    const response = ctx.response as Response
    return {
      status: response.status,
      headers: [...response.headers],
      body: await response.text()
    }
  } catch (err) {
    return { error: (err as Error).message }
  }
}

test('without `next`, returning nothing continues and returning a body answers', async () => {
  const log: string[] = []
  const steps = [
    use(ctx => {
      log.push('a')
      ctx.response.headers.set('x-a', '1')
    }),
    use(async _ctx => {
      await wait()
      log.push('b')
    }),
    use(ctx => {
      log.push('c')
      if (ctx.request.url.endsWith('/stop')) return { stopped: true }
    })
  ]
  const handler = () => {
    log.push('handler')
    return { ok: true }
  }

  expect(await outcome(steps, handler)).toMatchObject({ body: '{"ok":true}' })
  expect(log).toEqual(['a', 'b', 'c', 'handler'])

  log.length = 0
  const ctx = {
    ...makeCtx(),
    request: new Request('http://localhost/stop')
  } as Context
  expect(await runPipeline(steps, handler, ctx)).toEqual({ stopped: true })
  expect(log).toEqual(['a', 'b', 'c'])
})

test('async middlewares that never wait keep the pipeline synchronous on Bun', () => {
  const ctx = makeCtx()
  const steps = [use(async _ctx => {}), use(_ctx => {})]
  expect(runPipeline(steps, () => ({ ok: true }), ctx)).toEqual({ ok: true })
  expect(ctx.response).toBeInstanceOf(Response)
})

test('a middleware that asks for `next` and forgets it still fails, wrapped or not', async () => {
  const forgetful = ((_ctx, _next) => {}) as Middleware
  const wrapped: Middleware = (...args) => forgetful(...args)
  for (const fn of [forgetful, wrapped]) {
    let reached = false
    const result = await outcome([use(_ctx => {}), use(fn)], () => {
      reached = true
      return {}
    })
    expect(result.error).toContain('without calling next()')
    expect(reached).toBe(false)
  }
})

// `(ctx, ...rest)` has a length of 1, like a middleware without `next`.
function pass(fn: Middleware): Middleware {
  return (ctx, ...rest) => fn(ctx, ...rest)
}

test('`next` reached through rest parameters wraps what is downstream', async () => {
  const log: string[] = []
  const around = (name: string, before?: () => Promise<void>) =>
    pass(async (ctx, next) => {
      await before?.()
      log.push(`${name} in`)
      await next()
      log.push(`${name} out`)
      ctx.response.headers.set(`x-${name}`, '1')
    })
  const result = await outcome(
    [
      use(around('a')),
      use(_ctx => void log.push('plain')),
      use(around('b', wait)),
      use(pass((_ctx, next) => next()))
    ],
    () => {
      log.push('handler')
      return { ok: true }
    }
  )
  expect(log).toEqual(['a in', 'plain', 'b in', 'handler', 'b out', 'a out'])
  expect(result.headers).toContainEqual(['x-a', '1'])
  expect(result.headers).toContainEqual(['x-b', '1'])
})

test('a second next(), one not awaited, and one that comes too late are rejected', async () => {
  const twice = pass(async (_ctx, next) => {
    await next()
    await next()
  })
  expect((await outcome([use(twice)], () => ({}))).error).toContain(
    'already called'
  )

  const errors = spyOn(console, 'error').mockImplementation(() => {})
  const forgotten = pass(async (_ctx, next) => {
    next()
  })
  const slow = async () => {
    await wait()
    return {}
  }
  expect((await outcome([use(forgotten)], slow)).error).toContain('await it?')
  errors.mockRestore()

  // Neither runs the rest again nor skips the middleware being awaited.
  let late: Promise<unknown> | undefined
  let runs = 0
  const tooLate = pass((_ctx, next) => {
    late = wait().then(() => next())
    late.catch(() => {})
  })
  const guard: Middleware = async _ctx => {
    await Bun.sleep(5)
    return new Response(null, { status: 403 })
  }
  const denied = await outcome([use(tooLate), use(guard)], () => {
    runs++
    return {}
  })
  expect(denied.status).toBe(403)
  expect(runs).toBe(0)
  await expect(late).rejects.toThrow('had finished')
})

test('random chains answer the same with and without `next`', async () => {
  let seed = 7
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return (seed >>> 8) % n
  }
  const seen = new Set<string>()

  for (let round = 0; round < 1500; round++) {
    const plan = Array.from({ length: 1 + random(5) }, () => ({
      delay: random(3), // sync, async without waiting, async that waits
      act: random(12), // 0 answers, 1 throws, 2 answers with a Response
      linear: random(4) !== 0,
      provide: random(6) === 0
    }))
    const slowHandler = random(3)

    const build = (linear: boolean) => {
      const log: string[] = []
      const steps = plan.map((step, i): Step => {
        const act = (ctx: Context) => {
          log.push(`${i}`)
          ctx.response.headers.set(`x-${i}`, '1')
          if (step.act === 0) return { by: i }
          if (step.act === 1) throw new Error(`boom ${i}`)
          if (step.act === 2) return new Response(`${i}`, { status: 418 })
        }
        const delayed = async (ctx: Context) => {
          if (step.delay === 2) await Promise.resolve()
          return act(ctx)
        }
        if (step.provide) {
          return { kind: 'provide', fn: () => ({ [`p${i}`]: i }) }
        }
        if (linear && step.linear) {
          return use(step.delay === 0 ? ctx => act(ctx) : ctx => delayed(ctx))
        }
        return use(
          step.delay === 0
            ? (ctx, next) => act(ctx) ?? next()
            : async (ctx, next) => (await delayed(ctx)) ?? next()
        )
      })
      const handler = () => {
        log.push('handler')
        const body = { ok: round }
        if (slowHandler === 0) return body
        return slowHandler === 1
          ? Promise.resolve(body)
          : wait().then(() => body)
      }
      return { log, result: outcome(steps, handler) }
    }

    const withNext = build(false)
    const without = build(true)
    const expected = await withNext.result
    expect({ plan, result: await without.result, log: without.log }).toEqual({
      plan,
      result: expected,
      log: withNext.log
    })
    seen.add(
      expected.error ? 'error' : expected.status === 418 ? 'raw' : 'body'
    )
  }
  expect([...seen].sort()).toEqual(['body', 'error', 'raw'])
})
