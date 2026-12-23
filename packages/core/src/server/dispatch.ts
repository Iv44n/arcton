import type {
  Body,
  Context,
  HttpMethod,
  RouteHandler,
  RouteParams
} from '@arcton/contracts'
import { enforceBodyLimit } from '../http/body-limit.ts'
import { RequestContext } from '../http/context.ts'
import { Http } from '../http/errors.ts'
import { mapResponse } from '../http/response.ts'
import { primeIterable } from '../http/stream.ts'
import { pathnameOf, queryOf } from '../http/url.ts'
import { compilePipeline } from '../pipeline/compile.ts'
import { bodyLimitOf, type RouteRegistry } from '../routes/registry.ts'
import { isThenable } from '../utils/is-thenable.ts'
import { createErrorHandling, isHandlerFailure } from './error-handling.ts'

const notFoundError = Http.NotFound()

const notFoundHandler: RouteHandler = ctx => {
  ctx.response.status = notFoundError.status
  return { code: notFoundError.code, message: notFoundError.message }
}

function methodNotAllowedHandler(allowed: HttpMethod[]): RouteHandler {
  return () =>
    new Response(null, { status: 405, headers: { Allow: allowed.join(', ') } })
}

// Routes with steps already materialized ctx.response; a bare handler's body
// is mapped here. A sync body stays sync.
function toResponse(
  ctx: Context,
  body: Body | void
): Response | Promise<Response> {
  if (ctx.response instanceof Response) return ctx.response
  const primed = primeIterable(body)
  if (isThenable(primed)) {
    return Promise.resolve(primed).then(ready =>
      mapResponse(ready, ctx.response)
    )
  }
  return mapResponse(primed, ctx.response)
}

/** Builds the `request → Response` function an adapter serves. */
export function createDispatcher(
  registry: RouteRegistry,
  maxBodySize: number
): (request: Request) => Response | Promise<Response> {
  const { router } = registry
  const { resolveError, dispatchError } = createErrorHandling(registry)

  // 404/405 has no route, so no snapshot: every unscoped use() applies.
  const fallbackSteps = registry.steps.filter(
    step => step.kind === 'use' && step.scope === undefined
  )
  const respondNotFound = compilePipeline(fallbackSteps, notFoundHandler)

  // errorHandler is read per request: onError() may be called after listen().
  function createContext(
    request: Request,
    params: RouteParams,
    search: string
  ): Context {
    return new RequestContext(
      request,
      params,
      search,
      registry.errorHandler ? dispatchError : undefined
    )
  }

  function fail(ctx: Context, err: unknown): Promise<Response> {
    if (isHandlerFailure(ctx, err)) return Promise.reject(err)
    return resolveError(ctx, err)
  }

  function settle(
    ctx: Context,
    pending: PromiseLike<Body | void>
  ): Promise<Response> {
    return Promise.resolve(pending).then(
      body => {
        try {
          const response = toResponse(ctx, body)
          return isThenable(response)
            ? response.then(undefined, err => fail(ctx, err))
            : response
        } catch (err) {
          return fail(ctx, err)
        }
      },
      err => fail(ctx, err)
    )
  }

  // A synchronous handler yields its Response synchronously, with no promise
  // per request.
  function run(
    ctx: Context,
    handler: RouteHandler
  ): Response | Promise<Response> {
    try {
      const body = handler(ctx)
      if (isThenable(body)) return settle(ctx, body)
      const response = toResponse(ctx, body)
      return isThenable(response) ? settle(ctx, response) : response
    } catch (err) {
      return fail(ctx, err)
    }
  }

  function handle(request: Request): Response | Promise<Response> {
    const method = request.method as HttpMethod
    const url = request.url
    const result = router.matchPathname(method, pathnameOf(url))

    // On Bun, reading request.body builds a stream (~1.4 µs, and a slower
    // json()) and reading request.headers builds a Headers object. So a
    // method that normally has a body goes by its Content-Length, and any
    // other one only reads the headers if there is a body.
    if (
      method === 'POST' ||
      method === 'PUT' ||
      method === 'PATCH' ||
      request.body !== null
    ) {
      const limit =
        ('handler' in result && bodyLimitOf(result.handler)) || maxBodySize
      const limited = enforceBodyLimit(request, limit)
      if (limited === null) return new Response(null, { status: 413 })
      request = limited
    }

    if ('handler' in result) {
      return run(
        createContext(request, result.params, queryOf(url)),
        result.handler
      )
    }
    return run(
      createContext(request, {}, queryOf(url)),
      'notFound' in result
        ? respondNotFound
        : compilePipeline(
            fallbackSteps,
            methodNotAllowedHandler(result.allowed)
          )
    )
  }

  // An adapter expects a Response or a rejected promise, never a sync throw.
  return request => {
    try {
      return handle(request)
    } catch (err) {
      return Promise.reject(err)
    }
  }
}
