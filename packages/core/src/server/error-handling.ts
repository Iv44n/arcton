import type { Context } from '@arcton/contracts'
import type { ErrorDispatch } from '../http/context.ts'
import { defaultErrorResponse, isRequestError } from '../http/errors.ts'
import { mapResponse } from '../http/response.ts'
import { primeIterable } from '../http/stream.ts'
import type { RouteRegistry } from '../routes/registry.ts'

// Errors thrown by onError() itself, so they aren't handled a second time.
const handlerFailures = new WeakMap<Context, { error: unknown }>()

export function isHandlerFailure(ctx: Context, err: unknown): boolean {
  // `undefined` can be thrown too, so a missing entry must not match it.
  const failure = handlerFailures.get(ctx)
  return failure !== undefined && failure.error === err
}

export interface ErrorHandling {
  /** onError() first, then Arcton's own request errors, else rethrows. */
  resolveError(ctx: Context, err: unknown): Promise<Response>
  /** For the 'validate' step, which answers request errors in place. */
  dispatchError: ErrorDispatch
}

export function createErrorHandling(registry: RouteRegistry): ErrorHandling {
  async function resolveError(ctx: Context, err: unknown): Promise<Response> {
    if (registry.errorHandler) {
      const before = ctx.response
      const body = await primeIterable(await registry.errorHandler(err, ctx))
      if (body !== undefined) {
        // A Response materialized before the error belongs to a handler that
        // had already finished; only one that onError() set itself is kept.
        if (ctx.response instanceof Response && ctx.response !== before) {
          return ctx.response
        }
        const responseContext =
          ctx.response instanceof Response
            ? { headers: new Headers() }
            : ctx.response
        if (responseContext.status === undefined) {
          responseContext.status = isRequestError(err) ? err.status : 500
        }
        return mapResponse(body, responseContext)
      }
    }
    if (isRequestError(err)) return defaultErrorResponse(err)
    throw err
  }

  async function dispatchError(err: unknown, ctx: Context): Promise<Response> {
    try {
      return await resolveError(ctx, err)
    } catch (failure) {
      handlerFailures.set(ctx, { error: failure })
      throw failure
    }
  }

  return { resolveError, dispatchError }
}
