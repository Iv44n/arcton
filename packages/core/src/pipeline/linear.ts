import type { Body, Context, Middleware } from '@arcton/contracts'
import { isThenable } from '../utils/is-thenable.ts'
import { unwrap } from '../utils/unwrap.ts'
import { finalizeBody } from './finalize-body.ts'
import { complete, type Layer, MiddlewareCall } from './middleware.ts'
import type { Run } from './step.ts'

type Result = Body | void

/**
 * `ctx => {}` doesn't ask for `next`, so it continues when it returns nothing.
 * Exactly one parameter: `(...args) => wrapped(...args)` has a length of 0, and
 * a wrapped middleware that forgets next() must keep failing closed.
 */
export function isLinear(fn: Middleware): boolean {
  return fn.length === 1
}

// One request through consecutive linear middlewares. They run one after the
// other instead of inside each other, so there is nothing to allocate or wait
// for per middleware. `next` is still passed: `(ctx, ...rest)` may use it.
class LinearRun {
  readonly ctx: Context
  readonly layers: readonly Layer[]
  readonly run: Run
  /** The middleware running now; any other has already finished. */
  index = -1
  /** The current middleware's result is a promise, still to be awaited. */
  waiting = false
  /** Set once the current middleware calls next() after all. */
  call: MiddlewareCall | undefined = undefined

  constructor(ctx: Context, layers: readonly Layer[], run: Run) {
    this.ctx = ctx
    this.layers = layers
    this.run = run
  }

  next(index: number): Promise<void> {
    if (index !== this.index) {
      return Promise.reject(
        new Error('next() was called after this middleware had finished')
      )
    }
    if (this.call === undefined) {
      this.call = new MiddlewareCall(this.ctx, this.layers[index]!)
      this.call.returned = this.waiting
    }
    return this.call.next()
  }

  invoke(index: number): Result | Promise<Result> {
    return this.layers[index]!.fn(this.ctx, () => this.next(index)) as
      Result | Promise<Result>
  }

  /** Runs up to the first promise, which `waiting` tells from a final result. */
  advance(from: number): Result | Promise<Result> {
    const { length } = this.layers
    this.waiting = false
    for (let i = from; i < length; i++) {
      this.index = i
      const returned = this.invoke(i)
      if (this.call !== undefined) {
        return complete(this.call, this.call.accept(returned))
      }
      const result = unwrap(returned)
      if (result === undefined) continue
      if (isThenable(result)) {
        this.waiting = true
        return result
      }
      return this.respond(result)
    }
    this.index = length
    return this.run(this.ctx)
  }

  async resume(pending: Result | Promise<Result>): Promise<Result> {
    let result = pending
    while (this.waiting) {
      const value = await result
      if (this.call !== undefined) return this.call.check(value)
      if (value !== undefined) return this.respond(value)
      result = this.advance(this.index + 1)
    }
    return isThenable(result) ? await result : result
  }

  respond(body: Result): Result | Promise<Result> {
    this.index = this.layers.length
    return finalizeBody(this.ctx, body)
  }
}

/** Consecutive middlewares that don't take `next`, in order. */
export function compileLinear(chain: readonly Middleware[], run: Run): Run {
  const layers: Layer[] = chain.map((fn, i) => ({
    fn,
    inner: undefined,
    run: ctx => start(ctx, i + 1)
  }))

  function start(ctx: Context, from: number): Result | Promise<Result> {
    const linear = new LinearRun(ctx, layers, run)
    const result = linear.advance(from)
    return linear.waiting ? linear.resume(result) : result
  }
  return ctx => start(ctx, 0)
}
