import type {
  Body,
  BodyParser,
  Context,
  Middleware,
  RouteHandler,
  StandardSchemaV1
} from '@arcton/contracts'
import {
  defaultErrorResponse,
  isRequestError,
  UnsupportedMediaTypeError,
  ValidationError
} from '../errors'
import { mapResponse, primeIterable } from '../router/serialize'
import {
  DEFAULT_BODY_MEDIA_TYPE,
  NO_PARSERS,
  normalizeMediaType,
  parseBody
} from './body'

export type ErrorDispatch = (err: unknown, ctx: Context) => Promise<Response>

// The app's onError() dispatch rides on ctx under a symbol key, set once in
// the context's object literal — no per-request WeakMap entry or closure.
export const ERROR_DISPATCH: unique symbol = Symbol('arcton.errorDispatch')

type ContextWithDispatch = Context & { [ERROR_DISPATCH]?: ErrorDispatch }

export function bindErrorDispatch(ctx: Context, dispatch: ErrorDispatch): void {
  ;(ctx as ContextWithDispatch)[ERROR_DISPATCH] = dispatch
}

export type Step =
  | { kind: 'provide'; fn: (ctx: Context) => unknown | Promise<unknown> }
  | { kind: 'use'; fn: Middleware; scope?: string }
  | {
      kind: 'validate'
      params?: StandardSchemaV1
      query?: StandardSchemaV1
      body?: StandardSchemaV1
      bodyContent?: Record<string, StandardSchemaV1>
      bodyOptional?: boolean
    }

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
// Sync vs async: runPipeline returns the body itself, synchronously, when
// the whole chain completed without ever waiting — sync provide() steps and
// a sync handler (a non-thenable handler result is materialized right
// away). The first async step (an awaited provide(), validate, any 'use'
// middleware, an async handler) makes the result a Promise from there out.
// Past the empty fast path it never throws synchronously: a sync error
// becomes a rejected Promise. A 'use' step is always async by design — its
// next() starts the downstream from a microtask so the fire-and-forget /
// skipped-next() diagnostics keep working however fast the downstream is.
export function runPipeline(
  steps: Step[],
  handler: RouteHandler,
  ctx: Context,
  customParsers: ReadonlyMap<string, BodyParser> = NO_PARSERS
): Body | void | Promise<Body | void> {
  // Fast path: no provide()/use()/validate registered — same shape and
  // cost as calling the handler directly (its result, sync or Promise, goes
  // back untouched; a synchronous throw escapes too). ctx.response is never
  // touched here; the caller (Arcton's fetch handler) materializes it
  // instead.
  if (steps.length === 0) return handler(ctx)

  let i = 0
  let body: Body | void = undefined

  function materialize(result: Body | void): void {
    ctx.response = mapResponse(result, ctx.response)
  }

  // Finalizes a body: a streamable iterable is advanced to its first result
  // first (see primeIterable), so what runs before its first `yield` can
  // still set ctx.response, and a throw there fails like a throwing handler.
  // Anything else materializes right away, synchronously.
  function finalizeBody(result: Body | void): void | Promise<void> {
    const primed = primeIterable(result)
    if (isThenable(primed)) {
      return Promise.resolve(primed).then(ready => {
        body = ready
        materialize(ready)
      })
    }
    body = primed
    materialize(primed)
  }

  // Returns undefined when this step and everything downstream completed
  // synchronously, else a Promise. May throw synchronously; the catch at
  // the bottom of runPipeline (or guardedNext, which runs it inside a
  // promise job) turns that into a rejection.
  function next(): void | Promise<void> {
    const step = steps[i++]
    if (step === undefined) {
      const result = handler(ctx)
      if (isThenable(result)) {
        return Promise.resolve(result).then(finalizeBody)
      }
      return finalizeBody(result)
    }
    if (step.kind === 'provide') {
      const provided = step.fn(ctx)
      if (isThenable(provided)) {
        return Promise.resolve(provided).then(resolved => {
          Object.assign(ctx, resolved)
          return next()
        })
      }
      Object.assign(ctx, provided)
      return next()
    }
    if (step.kind === 'validate') {
      return runValidation(step, ctx, customParsers).then(
        () => next(),
        err => {
          if (!isRequestError(err)) throw err
          const dispatch = (ctx as ContextWithDispatch)[ERROR_DISPATCH]
          return Promise.resolve(
            dispatch ? dispatch(err, ctx) : defaultErrorResponse(err)
          ).then(response => {
            body = response // short-circuit: no next() call, mapResponse passes it through as-is
            materialize(response)
          })
        }
      )
    }
    // A fresh, single-use wrapper per 'use' step — calling it a second time
    // rejects instead of silently re-running everything downstream again.
    // `nextSettled` tracks whether that one call has resolved/rejected by
    // the time *this* middleware's own function returns — attached here,
    // before the promise is handed back, so it fires regardless of whether
    // the middleware ever awaits it (a fire-and-forget `next()` call, with
    // no `await`/`return`, otherwise races the downstream chain against the
    // response this step is about to produce).
    //
    // The downstream is started from a microtask (`Promise.resolve().then`)
    // rather than inline, on purpose: that detection relies on next() never
    // being settled by the time the middleware returns. With sync
    // provide()s/handlers downstream, running inline would settle it
    // immediately and a forgotten `await` would pass silently — until the
    // day the handler turns async. The microtask hop keeps next() always
    // asynchronous, so a 'use' step costs what it always did while the
    // steps around it (provide, handler) stay synchronous.
    let calledNext = false
    let nextSettled = false
    let outerChecked = false
    const guardedNext = (): Promise<void> => {
      if (calledNext) {
        const rejected = Promise.reject(
          new Error('next() was already called by this middleware')
        )
        rejected.catch(() => {}) // don't let an unobserved 2nd call crash the process too
        return rejected
      }
      calledNext = true
      // Running next() inside the promise job also folds a synchronous
      // throw (e.g. a handler that throws rather than rejecting) into a
      // rejection, so no separate try/catch is needed here.
      const pending = Promise.resolve().then(next)
      pending.then(
        () => {
          nextSettled = true
        },
        err => {
          nextSettled = true
          // Only the fire-and-forget path reaches here after outerChecked
          // is already true — a properly awaited/returned next() always
          // settles first, so this never fires for correct middleware.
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

    return Promise.resolve(step.fn(ctx, guardedNext)).then(result => {
      outerChecked = true
      // Every middleware either calls next() (continue) or returns a body/
      // Response (short-circuit) — neither is a state the pipeline contract
      // has a meaning for, so it's always a bug, never a legitimate no-op.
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
      if (result !== undefined) return finalizeBody(result)
    })
  }

  // Never throws synchronously: a sync error anywhere in the chain becomes
  // a rejected Promise, so callers handle one failure shape.
  try {
    const pending = next()
    return pending === undefined ? body : pending.then(() => body)
  } catch (err) {
    return Promise.reject(err)
  }
}

// The same rule `await` uses to decide whether to wait on a value.
function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

// Throws a ValidationError / UnsupportedMediaTypeError on the first failure.
async function runValidation(
  step: Extract<Step, { kind: 'validate' }>,
  ctx: Context,
  customParsers: ReadonlyMap<string, BodyParser>
): Promise<void> {
  const mutableCtx = ctx as unknown as Record<string, unknown>

  if (step.params) {
    const result = await step.params['~standard'].validate(ctx.params)
    if (result.issues) throw new ValidationError(result.issues)
    mutableCtx.params = result.value
  }

  if (step.query) {
    const result = await step.query['~standard'].validate(ctx.query)
    if (result.issues) throw new ValidationError(result.issues)
    mutableCtx.query = result.value
  }

  if (
    (step.body || step.bodyContent) &&
    step.bodyOptional &&
    ctx.request.body === null
  ) {
    mutableCtx.body = undefined
    if (step.bodyContent) mutableCtx.contentType = undefined
  } else if (step.body || step.bodyContent) {
    const mediaType = normalizeMediaType(
      ctx.request.headers.get('content-type') ?? ''
    )
    const schema = step.bodyContent
      ? Object.hasOwn(step.bodyContent, mediaType)
        ? step.bodyContent[mediaType]
        : undefined
      : mediaType === DEFAULT_BODY_MEDIA_TYPE
        ? step.body
        : undefined
    if (!schema) throw new UnsupportedMediaTypeError()

    const parsed = await parseBody(ctx.request, customParsers)
    if (!parsed.ok) {
      throw parsed.reason === 'invalid-body'
        ? new ValidationError([{ message: 'Invalid request body' }])
        : new UnsupportedMediaTypeError()
    }

    const result = await schema['~standard'].validate(parsed.value)
    if (result.issues) throw new ValidationError(result.issues)
    mutableCtx.body = result.value
    if (step.bodyContent) mutableCtx.contentType = mediaType
  }
}
