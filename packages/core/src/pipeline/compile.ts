import type { BodyParser, Middleware, RouteHandler } from '@arcton/contracts'
import { NO_PARSERS } from '../http/body-parser.ts'
import { isThenable } from '../utils/is-thenable.ts'
import { unwrap } from '../utils/unwrap.ts'
import { finalizeBody } from './finalize-body.ts'
import { compileLinear, isLinear } from './linear.ts'
import { compileMiddleware } from './middleware.ts'
import { compileProvide } from './provide.ts'
import type { Run, Step } from './step.ts'
import { compileValidate } from './validate.ts'

// Composed once at registration, from the handler outwards. The result stays
// synchronous until a step waits, and never throws synchronously.
// Closures, not `new Function`: that is interpreted under `bun compile` and
// refused by runtimes that forbid eval.
export function compilePipeline(
  steps: readonly Step[],
  handler: RouteHandler,
  customParsers: ReadonlyMap<string, BodyParser> = NO_PARSERS
): RouteHandler {
  // No steps: the caller (Arcton's fetch handler) materializes ctx.response.
  if (steps.length === 0) return handler

  let run: Run = ctx => {
    const result = unwrap(handler(ctx))
    return isThenable(result)
      ? Promise.resolve(result).then(body => finalizeBody(ctx, body))
      : finalizeBody(ctx, result)
  }
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]!
    if (step.kind === 'provide') {
      run = compileProvide(step.fn, run)
    } else if (step.kind === 'validate') {
      run = compileValidate(step, customParsers, run)
    } else {
      const linear = isLinear(step.fn)
      const chain: Middleware[] = [step.fn]
      for (
        let outer = steps[i - 1];
        outer?.kind === 'use' && isLinear(outer.fn) === linear;
      ) {
        chain.unshift(outer.fn)
        outer = steps[--i - 1]
      }
      run = linear ? compileLinear(chain, run) : compileMiddleware(chain, run)
    }
  }

  return ctx => {
    try {
      return run(ctx)
    } catch (err) {
      return Promise.reject(err)
    }
  }
}
