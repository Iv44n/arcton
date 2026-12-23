import type { BodyParser, RouteHandler } from '@arcton/contracts'
import { NO_PARSERS } from '../http/body-parser.ts'
import { isThenable } from '../utils/is-thenable.ts'
import { finalizeBody } from './finalize-body.ts'
import { compileUse } from './middleware.ts'
import { compileProvide } from './provide.ts'
import type { Run, Step } from './step.ts'
import { compileValidate } from './validate.ts'

// provide()/use()/route validation share one registration-order sequence.
// - A 'provide' step is transparent: merges its result into the same ctx
//   object and continues immediately — no pre/post of its own, no next().
//   If fn returns a non-thenable the merge and the continuation are
//   synchronous (no Promise, no microtask); a thenable is awaited first.
// - A 'use' step keeps full onion semantics: next()/body-closure, can
//   short-circuit, observe/mutate ctx.response, etc.
// - A 'validate' step runs each declared schema against the current
//   params/query/body, in that order, and overwrites ctx with the
//   validated output — never the raw pre-validation value. The first
//   failing schema raises a ValidationError (or an UnsupportedMediaTypeError
//   for an unsupported body Content-Type), answered right there — via the
//   onError() dispatch bound to ctx, else its default 400/415 — and
//   short-circuits like a middleware that returns a Body without calling
//   next(): nothing downstream runs, and enclosing middleware sees a normal
//   response.
// Runtime visibility here matches what ArctonApp<TProvided> promises at the
// type level exactly, not just conservatively: order of registration
// determines both what each step's type sees and what it actually gets at
// request time, because they're the same array walked in the same order.
//
// Every time a body finalizes at some layer (the handler resolving, a step
// short-circuiting, or a step replacing the body after next()), ctx.response
// is immediately materialized into the real Response via mapResponse — using
// whatever ctx.response already holds as the base, so headers an inner layer
// already set survive a later replace. A raw Response always wins outright
// (mapResponse's own escape-hatch rule), at any layer, not just the
// outermost. Materializing before unwinding to the next layer out is what
// lets post-next() middleware mutate ctx.response.headers and have it stick
// — but status/statusText have no setter on a real Response, so they can
// only be set before this point (by the handler or by pre-next() code),
// never overridden by a post-next() layer once materialized.
//
// Sync vs async: the compiled handler returns the body itself, synchronously,
// when the whole chain completed without ever waiting — sync provide() steps
// and a sync handler. The first async step (an awaited provide(), validate,
// any 'use' middleware, an async handler) makes the result a Promise from
// there out. With at least one step it never throws synchronously: a sync
// error becomes a rejected Promise.
//
// The steps are composed once, at registration, from the handler outwards:
// a request only calls through the stages its route has. Plain closures, not
// generated source — `new Function` is interpreted under `bun compile` and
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
