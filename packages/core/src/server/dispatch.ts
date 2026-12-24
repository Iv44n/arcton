import type {
  Body,
  Context,
  HttpMethod,
  RouteHandler,
  RouteParams,
  RuntimeRoute
} from '@arcton/contracts'
import { enforceBodyLimit } from '../http/body-limit.ts'
import {
  type ErrorHeaders,
  errorHeadersOf,
  RequestContext
} from '../http/context.ts'
import { Http } from '../http/errors.ts'
import {
  isUntouched,
  mapResponse,
  plainJsonResponse
} from '../http/response.ts'
import { primeIterable } from '../http/stream.ts'
import { pathnameOf } from '../http/url.ts'
import { compilePipeline } from '../pipeline/compile.ts'
import { bodyLimitOf, type RouteRegistry } from '../routes/registry.ts'
import { isThenable } from '../utils/is-thenable.ts'
import { unwrap } from '../utils/unwrap.ts'
import { createErrorHandling, isHandlerFailure } from './error-handling.ts'
import { shortcutRoutes } from './shortcut-routes.ts'

const notFoundError = Http.NotFound()

const notFoundHandler: RouteHandler = ctx => {
  ctx.response.status = notFoundError.status
  return { code: notFoundError.code, message: notFoundError.message }
}

function methodNotAllowedHandler(allowed: HttpMethod[]): RouteHandler {
  return () =>
    new Response(null, { status: 405, headers: { Allow: allowed.join(', ') } })
}

// On Bun, reading request.body builds a stream (~1.4 µs, and a slower json())
// and reading request.headers builds a Headers object. So a method that
// normally has a body goes by its Content-Length, and any other one only reads
// the headers if there is a body. A GET or HEAD Request can't have one.
function mayHaveBody(method: HttpMethod, request: Request): boolean {
  if (method === 'GET' || method === 'HEAD') return false
  return (
    method === 'POST' ||
    method === 'PUT' ||
    method === 'PATCH' ||
    request.body !== null
  )
}

// An error nobody handled gets the 500 an adapter would send: past this point
// there is no response to put the headers on.
async function withErrorHeaders(
  failed: Promise<Response>,
  apply: ErrorHeaders
): Promise<Response> {
  let response: Response
  try {
    response = await failed
  } catch (err) {
    console.error(err)
    response = new Response('Internal Server Error', { status: 500 })
  }
  // A copy: the headers of a fetch() or a redirect can be immutable.
  const copy = new Response(response.body, response)
  apply(copy.headers)
  return copy
}

export interface Dispatcher {
  /** Answers any request. */
  fetch(request: Request): Response | Promise<Response>
  /** Answers one route, once something else has matched it. */
  routes: RuntimeRoute[]
}

export function createDispatcher(
  registry: RouteRegistry,
  maxBodySize: number,
  infersTextType = false
): Dispatcher {
  const { router } = registry
  const { resolveError, dispatchError } = createErrorHandling(registry)

  // 404/405 has no route, so no snapshot: every unscoped use() applies.
  const fallbackSteps = registry.steps.filter(
    step => step.kind === 'use' && step.scope === undefined
  )
  const respondNotFound = compilePipeline(fallbackSteps, notFoundHandler)

  // Routes with steps already materialized ctx.response; a bare handler's body
  // is mapped here. A sync body stays sync.
  function toResponse(
    ctx: Context,
    body: Body | void
  ): Response | Promise<Response> {
    if (ctx.response instanceof Response) return ctx.response
    // Nothing but the server reads this Response, so the type can be left out.
    if (
      infersTextType &&
      typeof body === 'string' &&
      isUntouched(ctx.response)
    ) {
      return new Response(body)
    }
    const json = plainJsonResponse(body, ctx.response)
    if (json) return json
    const primed = primeIterable(body)
    if (isThenable(primed)) {
      return Promise.resolve(primed).then(ready =>
        mapResponse(ready, ctx.response)
      )
    }
    return mapResponse(primed, ctx.response)
  }

  // errorHandler is read per request: onError() may be called after listen().
  function createContext(request: Request, params: RouteParams): Context {
    return new RequestContext(
      request,
      params,
      registry.errorHandler ? dispatchError : undefined
    )
  }

  function fail(ctx: Context, err: unknown): Promise<Response> {
    const failed = isHandlerFailure(ctx, err)
      ? Promise.reject(err)
      : resolveError(ctx, err)
    const errorHeaders = errorHeadersOf(ctx)
    return errorHeaders ? withErrorHeaders(failed, errorHeaders) : failed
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
      const body = unwrap(handler(ctx))
      if (isThenable(body)) return settle(ctx, body)
      const response = toResponse(ctx, body)
      return isThenable(response) ? settle(ctx, response) : response
    } catch (err) {
      return fail(ctx, err)
    }
  }

  function handle(request: Request): Response | Promise<Response> {
    const method = request.method as HttpMethod
    const result = router.matchPathname(method, pathnameOf(request.url))

    if (mayHaveBody(method, request)) {
      const limit =
        ('handler' in result && bodyLimitOf(result.handler)) || maxBodySize
      const limited = enforceBodyLimit(request, limit)
      if (limited === null) return new Response(null, { status: 413 })
      request = limited
    }

    if ('handler' in result) {
      return run(createContext(request, result.params), result.handler)
    }
    return run(
      createContext(request, {}),
      'notFound' in result
        ? respondNotFound
        : compilePipeline(
            fallbackSteps,
            methodNotAllowedHandler(result.allowed)
          )
    )
  }

  // An adapter expects a Response or a rejected promise, never a sync throw.
  function fetch(request: Request): Response | Promise<Response> {
    try {
      return handle(request)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  const { records } = registry
  const registered = records.length

  function shortcut(
    method: HttpMethod,
    handler: RouteHandler
  ): RuntimeRoute['handler'] {
    const limit = bodyLimitOf(handler) ?? maxBodySize
    return (request, params) => {
      // A route added after listen() may take precedence over this one.
      if (records.length !== registered) return fetch(request)
      try {
        if (mayHaveBody(method, request)) {
          const limited = enforceBodyLimit(request, limit)
          if (limited === null) return new Response(null, { status: 413 })
          request = limited
        }
        return run(createContext(request, params), handler)
      } catch (err) {
        return Promise.reject(err)
      }
    }
  }

  return {
    fetch,
    routes: shortcutRoutes(
      router.root,
      registry.websocketRoutes.map(route => route.path)
    ).map(({ method, path, handler }) => ({
      method,
      path,
      handler: shortcut(method, handler)
    }))
  }
}
