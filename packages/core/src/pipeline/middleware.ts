import type { Body, Middleware } from '@arcton/contracts'
import { isThenable } from '../utils/is-thenable.ts'
import { finalizeBody } from './finalize-body.ts'
import type { Run } from './step.ts'

const RESOLVED = Promise.resolve()

// next() is single-use: a second call rejects instead of silently re-running
// everything downstream. `nextSettled` tracks whether that one call finished
// by the time the middleware's own function returns; it is attached before
// the promise is handed back, so it fires whether or not the middleware ever
// awaits it (a fire-and-forget `next()` otherwise races the response this
// step is about to produce).
//
// The downstream starts from a microtask rather than inline, on purpose: that
// detection relies on next() never being settled by the time the middleware
// returns. Run inline, a sync downstream would settle it immediately and a
// forgotten `await` would pass silently — until the day the handler turns
// async.
export function compileUse(fn: Middleware, run: Run): Run {
  return ctx => {
    let body: Body | void = undefined
    let calledNext = false
    let nextSettled = false
    let outerChecked = false

    const next = (): Promise<void> => {
      if (calledNext) {
        const rejected = Promise.reject(
          new Error('next() was already called by this middleware')
        )
        rejected.catch(() => {}) // don't let an unobserved 2nd call crash the process too
        return rejected
      }
      calledNext = true
      const pending = RESOLVED.then((): void | Promise<void> => {
        const result = run(ctx)
        if (isThenable(result)) {
          return Promise.resolve(result).then(value => {
            body = value
          })
        }
        body = result
      })
      pending.then(
        () => {
          nextSettled = true
        },
        err => {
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
      )
      return pending
    }

    return Promise.resolve(fn(ctx, next)).then(result => {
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
    })
  }
}
