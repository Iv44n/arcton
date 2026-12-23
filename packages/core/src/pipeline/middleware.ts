import type { Body, Context, Middleware } from '@arcton/contracts'
import { isThenable } from '../utils/is-thenable.ts'
import { finalizeBody } from './finalize-body.ts'
import type { Run } from './step.ts'

type Result = Body | void

const RESOLVED = Promise.resolve()
const noop = () => {}

/** A middleware and what next() leads to: another one, or the rest. */
export interface Layer {
  readonly fn: Middleware
  readonly inner: Layer | undefined
  readonly run: Run
}

function repeatedNext(): Promise<never> {
  const repeated = Promise.reject(
    new Error('next() was already called by this middleware')
  )
  repeated.catch(noop) // don't let an unobserved 2nd call crash the process too
  return repeated
}

function assertContinued(call: MiddlewareCall, result: Result): void {
  // Every middleware either calls next() (continue) or returns a body/
  // Response (short-circuit) — neither is always a bug.
  if (call.pending !== undefined) {
    throw new Error(
      'Middleware returned before its own next() call finished — did you forget to await it?'
    )
  }
  if (result === undefined) {
    throw new Error(
      'Middleware completed without calling next() or returning a response. ' +
        'One that takes just `ctx` continues by itself'
    )
  }
}

// A tick late: `err` may have been there from the start.
function failNext(call: MiddlewareCall, err: unknown): Promise<never> {
  const failed = RESOLVED.then(() => {
    call.settled = true
    // Only the fire-and-forget path gets here once checked — an
    // awaited/returned next() always settles first.
    if (call.checked) {
      console.error(
        "Arcton: a middleware's next() call rejected after the " +
          'middleware itself had already returned (fire-and-forget):',
        err
      )
    }
    throw err
  })
  failed.catch(() => call.pending?.catch(noop)) // nor an unobserved failure
  return failed
}

// One middleware's run within a chain of them. Allocated per middleware and
// request, so it holds what would otherwise be five closures, and each layer
// waits for the next with a single promise. Whatever is rare lives outside,
// to keep these methods small enough to be inlined.
//
// A forgotten `await next()` is detected by microtask order: `settled` is set
// after the check of a middleware that didn't wait, and before the check of
// one that did. A Run never returns a promise that is already settled, which
// is what makes that hold for an async downstream.
export class MiddlewareCall {
  readonly ctx: Context
  readonly layer: Layer
  body: Result = undefined
  /** What next() returned, `undefined` until it is called. */
  pending: Promise<void> | undefined = undefined
  /** The middleware function has returned a promise. */
  returned = false
  settled = false
  checked = false

  constructor(ctx: Context, layer: Layer) {
    this.ctx = ctx
    this.layer = layer
  }

  /** The body, or the middleware's own promise: `check` has yet to run on it. */
  start(): Result | PromiseLike<Result> {
    return this.accept(this.layer.fn(this.ctx, () => this.next()))
  }

  accept(result: Result | PromiseLike<Result>): Result | PromiseLike<Result> {
    // `return next()` over a downstream that is already done: nothing to wait.
    if ((result as unknown) === RESOLVED && this.pending === RESOLVED) {
      return this.body
    }
    if (!isThenable(result)) return this.check(result)
    this.returned = true
    return result
  }

  next(): Promise<void> {
    if (this.pending !== undefined) return repeatedNext()
    // Set before running: a re-entrant next() has to be rejected as well.
    this.pending = RESOLVED
    const { inner, run } = this.layer
    try {
      return inner === undefined
        ? this.follow(run(this.ctx))
        : this.enter(new MiddlewareCall(this.ctx, inner))
    } catch (err) {
      return (this.pending = failNext(this, err))
    }
  }

  enter(inner: MiddlewareCall): Promise<void> {
    const result = inner.start()
    if (!inner.returned) return this.follow(result)
    this.pending = Promise.resolve(result).then(
      value => this.leave(inner, value),
      err => failNext(this, err)
    )
    inner.settleIfDone()
    return this.pending
  }

  leave(inner: MiddlewareCall, value: Result): void | Promise<void> {
    let body: Result | Promise<Result>
    try {
      body = inner.check(value)
    } catch (err) {
      return failNext(this, err)
    }
    if (isThenable(body)) return this.wait(body)
    this.body = body
    // Without a next() of its own, `inner` may have been done from the start.
    if (inner.pending === undefined) this.settleNextTick()
    else this.settled = true
  }

  follow(result: Result | PromiseLike<Result>): Promise<void> {
    if (isThenable(result)) return (this.pending = this.wait(result))
    this.body = result
    // Called after an `await`: the middleware's own promise, if it doesn't wait
    // for this one, settles before the second tick.
    if (this.returned) RESOLVED.then(() => this.settleNextTick())
    return RESOLVED
  }

  wait(result: PromiseLike<Result>): Promise<void> {
    return Promise.resolve(result).then(
      body => {
        this.body = body
        this.settled = true
      },
      err => failNext(this, err)
    )
  }

  // Queued behind the check if the middleware is already done, and ahead of it
  // if it is waiting for next().
  settleIfDone(): void {
    if (this.pending === RESOLVED) this.settleNextTick()
  }

  settleNextTick(): void {
    RESOLVED.then(() => {
      this.settled = true
    })
  }

  check(result: Result): Result | Promise<Result> {
    this.checked = true
    if (!this.settled) assertContinued(this, result)
    return result === undefined ? this.body : finalizeBody(this.ctx, result)
  }
}

/** What the outermost call of a chain resolves to, once it is checked. */
export function complete(
  call: MiddlewareCall,
  result: Result | PromiseLike<Result>
): Result | Promise<Result> {
  if (!call.returned) return result as Result | Promise<Result>
  const checked = Promise.resolve(result).then(value => call.check(value))
  call.settleIfDone()
  return checked
}

/** Consecutive middlewares, outermost first, around everything downstream. */
export function compileMiddleware(chain: readonly Middleware[], run: Run): Run {
  const outermost = chain.reduceRight<Layer | undefined>(
    (inner, fn) => ({ fn, inner, run }),
    undefined
  )!
  return ctx => {
    const call = new MiddlewareCall(ctx, outermost)
    return complete(call, call.start())
  }
}
