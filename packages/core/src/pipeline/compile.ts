import type { BodyParser, RouteHandler } from '@arcton/contracts'
import { NO_PARSERS } from '../http/body-parser.ts'
import { isThenable } from '../utils/is-thenable.ts'
import { finalizeBody } from './finalize-body.ts'
import { compileUse } from './middleware.ts'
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
    const result = handler(ctx)
    return isThenable(result)
      ? Promise.resolve(result).then(body => finalizeBody(ctx, body))
      : finalizeBody(ctx, result)
  }
  for (const step of steps.toReversed()) {
    run =
      step.kind === 'provide'
        ? compileProvide(step.fn, run)
        : step.kind === 'use'
          ? compileUse(step.fn, run)
          : compileValidate(step, customParsers, run)
  }

  return ctx => {
    try {
      return run(ctx)
    } catch (err) {
      return Promise.reject(err)
    }
  }
}
