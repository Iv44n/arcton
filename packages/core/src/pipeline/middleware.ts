import type { Body, Middleware } from '@arcton/contracts'
import { isThenable } from '../utils/is-thenable.ts'
import { finalizeBody } from './finalize-body.ts'
import type { Run } from './step.ts'

const RESOLVED = Promise.resolve()
const noop = () => {}

// A forgotten `await next()` is detected by microtask order: `nextSettled` is
// set two ticks after next() at the earliest, while the check on a middleware
// that didn't wait runs one tick after it. A Run never returns a promise that
// is already settled, which is what makes that hold for an async downstream.
export function compileUse(fn: Middleware, run: Run): Run {
  return ctx => {
    let body: Body | void = undefined
    let calledNext = false
    let nextSettled = false
    let outerChecked = false

    const fulfilled = (value: Body | void): void => {
      nextSettled = true
      body = value
    }
    const rejected = (err: unknown): void => {
      nextSettled = true
      // Only the fire-and-forget path gets here with outerChecked set —
      // an awaited/returned next() always settles first.
      if (outerChecked) {
        console.error(
          "Arcton: a middleware's next() call rejected after the " +
            'middleware itself had already returned (fire-and-forget):',
          err
        )
      }
    }

    const next = (): Promise<void> => {
      if (calledNext) {
        const repeated = Promise.reject(
          new Error('next() was already called by this middleware')
        )
        repeated.catch(noop) // don't let an unobserved 2nd call crash the process too
        return repeated
      }
      calledNext = true

      let pending: Promise<void>
      try {
        const result = run(ctx)
        if (isThenable(result)) {
          pending = Promise.resolve(result).then(fulfilled, err => {
            pending.catch(noop) // nor an unobserved failure
            rejected(err)
            throw err
          })
          return pending
        }
        body = result
        pending = RESOLVED.then(noop)
      } catch (err) {
        pending = RESOLVED.then(() => {
          throw err
        })
      }
      pending.then(() => {
        nextSettled = true
      }, rejected)
      return pending
    }

    const check = (result: Body | void): Body | void | Promise<Body | void> => {
      outerChecked = true
      // Every middleware either calls next() (continue) or returns a body/
      // Response (short-circuit) — neither is always a bug.
      if (!calledNext && result === undefined) {
        throw new Error(
          'Middleware completed without calling next() or returning a response'
        )
      }
      if (calledNext && !nextSettled) {
        throw new Error(
          'Middleware returned before its own next() call finished — did you forget to await it?'
        )
      }
      return result === undefined ? body : finalizeBody(ctx, result)
    }

    const result = fn(ctx, next)
    return isThenable(result)
      ? Promise.resolve(result).then(check)
      : check(result)
  }
}
