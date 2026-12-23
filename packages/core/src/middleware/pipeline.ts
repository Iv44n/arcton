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

// The app's onError() dispatch rides on ctx under a symbol key, set once when
// the context is created — no per-request WeakMap entry or closure.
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
type Run = (ctx: Context) => Body | void | Promise<Body | void>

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

// A streamable iterable is advanced to its first result first (see
// primeIterable), so what runs before its first `yield` can still set
// ctx.response, and a throw there fails like a throwing handler. Anything
// else materializes right away, synchronously.
function finalizeBody(
  ctx: Context,
  result: Body | void
): Body | void | Promise<Body | void> {
  const primed = primeIterable(result)
  if (isThenable(primed)) {
    return Promise.resolve(primed).then(ready => {
      ctx.response = mapResponse(ready, ctx.response)
      return ready
    })
  }
  ctx.response = mapResponse(primed, ctx.response)
  return primed
}

function compileProvide(
  fn: (ctx: Context) => unknown | Promise<unknown>,
  run: Run
): Run {
  return ctx => {
    const provided = fn(ctx)
    if (isThenable(provided)) {
      return Promise.resolve(provided).then(resolved => {
        Object.assign(ctx, resolved)
        return run(ctx)
      })
    }
    Object.assign(ctx, provided)
    return run(ctx)
  }
}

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
function compileUse(fn: Middleware, run: Run): Run {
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

type ValidateStep = Extract<Step, { kind: 'validate' }>
type Check = (ctx: Context) => void | Promise<void>

function compileValidate(
  step: ValidateStep,
  customParsers: ReadonlyMap<string, BodyParser>,
  run: Run
): Run {
  const checks: Check[] = []
  if (step.params) {
    checks.push(
      compileCheck(
        step.params,
        ctx => ctx.params,
        (ctx, value) => {
          ctx.params = value as Context['params']
        }
      )
    )
  }
  if (step.query) {
    checks.push(
      compileCheck(
        step.query,
        ctx => ctx.query,
        (ctx, value) => {
          ctx.query = value as Context['query']
        }
      )
    )
  }
  if (step.body || step.bodyContent) {
    checks.push(compileBodyCheck(step, customParsers))
  }

  const validate = async (ctx: Context): Promise<void> => {
    for (const check of checks) {
      const pending = check(ctx)
      if (pending) await pending
    }
  }

  return ctx =>
    validate(ctx).then(
      () => run(ctx),
      err => {
        if (!isRequestError(err)) throw err
        const dispatch = (ctx as ContextWithDispatch)[ERROR_DISPATCH]
        return Promise.resolve(
          dispatch ? dispatch(err, ctx) : defaultErrorResponse(err)
        ).then(response => {
          ctx.response = mapResponse(response, ctx.response)
          return response
        })
      }
    )
}

function outputOf(result: StandardSchemaV1.Result<unknown>): unknown {
  if (result.issues) throw new ValidationError(result.issues)
  return result.value
}

function compileCheck(
  schema: StandardSchemaV1,
  read: (ctx: Context) => unknown,
  write: (ctx: Context, value: unknown) => void
): Check {
  const standard = schema['~standard']
  return ctx => {
    const result = standard.validate(read(ctx))
    if (isThenable(result)) {
      return Promise.resolve(result).then(settled =>
        write(ctx, outputOf(settled))
      )
    }
    write(ctx, outputOf(result))
  }
}

function compileBodyCheck(
  step: ValidateStep,
  customParsers: ReadonlyMap<string, BodyParser>
): Check {
  const byMediaType = step.bodyContent !== undefined
  const standards = new Map(
    Object.entries(
      step.bodyContent ?? { [DEFAULT_BODY_MEDIA_TYPE]: step.body! }
    ).map(([mediaType, schema]) => [mediaType, schema['~standard']])
  )

  return async ctx => {
    const target = ctx as { body?: unknown; contentType?: string }
    if (step.bodyOptional && ctx.request.body === null) {
      target.body = undefined
      if (byMediaType) target.contentType = undefined
      return
    }

    const mediaType = normalizeMediaType(
      ctx.request.headers.get('content-type') ?? ''
    )
    const standard = standards.get(mediaType)
    if (!standard) throw new UnsupportedMediaTypeError()

    const parsed = await parseBody(ctx.request, customParsers, mediaType)
    if (!parsed.ok) {
      throw parsed.reason === 'invalid-body'
        ? new ValidationError([{ message: 'Invalid request body' }])
        : new UnsupportedMediaTypeError()
    }

    const result = standard.validate(parsed.value)
    target.body = outputOf(isThenable(result) ? await result : result)
    if (byMediaType) target.contentType = mediaType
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
